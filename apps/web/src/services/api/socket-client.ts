import type { CredentialSnapshot } from "fzkit/session";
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

const stopSocket = () => {
  attempt += 1;
  used = undefined;
  recovering = false;
  retried = false;
  socket.disconnect();
  socket.sendBuffer.length = 0;
};

const authenticate = async (send: (data: { token: string }) => void) => {
  const { credential, signal } = authSession;
  if (!credential) return stopSocket();
  const current = ++attempt;
  used = undefined;
  recovering = false;
  signal.addEventListener("abort", stopSocket, { once: true });
  try {
    const snapshot = await credential.getCredential();
    if (current !== attempt || signal.aborted) return;
    if (!snapshot.token) return stopSocket();
    used = snapshot;
    send({ token: snapshot.token });
  } catch {
    if (current === attempt) stopSocket();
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
  if (!credential || !used || recovering || signal.aborted) return;
  if (retried) return stopSocket();
  const current = attempt;
  recovering = true;
  try {
    await credential.recover(used);
    if (current !== attempt || signal.aborted) return;
    retried = true;
    used = undefined;
    socket.disconnect();
    socket.connect();
  } catch {
    if (current === attempt) stopSocket();
  } finally {
    if (current === attempt) recovering = false;
  }
};

socket.on("connected", () => {
  retried = false;
});

socket.on("exception", (error) => {
  if (error.status === 401) {
    void handleRefreshAndReconnect();
  }
});
