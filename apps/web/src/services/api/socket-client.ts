import { syncStoredSession } from "@/stores/user";
import axios from "axios";
import type { CredentialSnapshot } from "fzkit/session";
import { isCredentialError } from "fzkit/session";
import { io, Socket } from "socket.io-client";
import { authSession } from "./new-http";
import type {
  ClientToServerEvents,
  ServerToClientEvents,
} from "./socket-event.types";

let used: CredentialSnapshot | undefined;
let recovering = false;
let retried = false;
let attempt = 0;
let sessionSignal: AbortSignal | undefined;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 1000;

const cancelRetry = () => {
  clearTimeout(retryTimer);
  retryTimer = undefined;
};

export const stopSocket = () => {
  attempt += 1;
  cancelRetry();
  retryDelay = 1000;
  sessionSignal?.removeEventListener("abort", stopSocket);
  sessionSignal = undefined;
  used = undefined;
  recovering = false;
  retried = false;
  socket.disconnect();
  socket.sendBuffer.length = 0;
};

const retryAfterRefreshFailure = (error: unknown, retry: () => void) => {
  const cause = isCredentialError(error, "refresh-failed") && error.cause;
  if (
    !axios.isAxiosError(cause) ||
    axios.isCancel(cause) ||
    (cause.response &&
      cause.response.status < 500 &&
      cause.response.status !== 429)
  ) {
    stopSocket();
    return;
  }

  let delay = retryDelay;
  if (cause.response?.status === 429) {
    const headers = cause.response.headers;
    const value = headers["retry-after"] ?? headers["Retry-After"];
    const seconds = String(value).trim();
    const milliseconds = Number(seconds) * 1000;
    if (/^\d+$/.test(seconds) && milliseconds <= 2_147_483_647) {
      delay = milliseconds;
    }
  }

  const current = attempt;
  const signal = sessionSignal;
  socket.disconnect();
  cancelRetry();
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    if (current === attempt && !signal?.aborted && syncStoredSession()) retry();
  }, delay);
  retryDelay = Math.min(2 * retryDelay, 30_000);
};

const authenticate = async (send: (data: { token: string }) => void) => {
  const { credential, signal } = authSession;
  if (!credential || signal.aborted || !syncStoredSession())
    return stopSocket();
  const current = ++attempt;
  cancelRetry();
  used = undefined;
  recovering = false;
  if (sessionSignal !== signal) {
    sessionSignal?.removeEventListener("abort", stopSocket);
    sessionSignal = signal;
    signal.addEventListener("abort", stopSocket, { once: true });
  }
  try {
    const snapshot = await credential.getCredential();
    if (current !== attempt || signal.aborted || !syncStoredSession()) return;
    if (!snapshot.token) return stopSocket();
    used = snapshot;
    send({ token: snapshot.token });
  } catch (error) {
    if (current === attempt && !signal.aborted) {
      retryAfterRefreshFailure(error, () => socket.connect());
    }
  }
};

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(
  "/socket",
  {
    autoConnect: false,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    transports: ["websocket", "polling"],
    auth: authenticate,
  },
);

export const joinRoom = (room: string): void => {
  socket.emit("join-room", { room });
};

export const leaveRoom = (room: string): void => {
  socket.emit("leave-room", { room });
};

export const handleRefreshAndReconnect = async (): Promise<void> => {
  const { credential, signal } = authSession;
  if (
    !credential ||
    !used ||
    recovering ||
    retryTimer !== undefined ||
    signal.aborted
  )
    return;
  if (!syncStoredSession()) return;
  if (retried) return stopSocket();
  const current = attempt;
  recovering = true;
  try {
    await credential.recover(used);
    if (current !== attempt || signal.aborted || !syncStoredSession()) return;
    retried = true;
    used = undefined;
    socket.disconnect();
    socket.connect();
  } catch (error) {
    if (current === attempt && !signal.aborted) {
      retryAfterRefreshFailure(error, () => void handleRefreshAndReconnect());
    }
  } finally {
    if (current === attempt) recovering = false;
  }
};

socket.on("connected", () => {
  retried = false;
  retryDelay = 1000;
});

socket.on("exception", (error) => {
  if (error.status === 401) {
    void handleRefreshAndReconnect();
  }
});
