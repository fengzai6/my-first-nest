import type { IJwtToken } from "@/services/types/token";
import type { IUser } from "@/services/types/user";
import { create, type StateCreator } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface IUserStore {
  user: IUser;
  jwtToken: IJwtToken | null;
  sessionId: string | null;
  setUser: (user: IUser) => void;
  setJwtToken: (jwtToken: IJwtToken) => void;
  renewJwtToken: (jwtToken: IJwtToken) => void;
  logout: (reason?: "expired") => void;
}

const defaultUser: IUser = {
  id: "",
  displayName: "",
  username: "",
  email: "",
  isActive: false,
  specialRoles: [],
  roles: [],
  createdAt: "",
  updatedAt: "",
};

const STORAGE_KEY = "USER_STORE";
const loggedOut = { user: defaultUser, jwtToken: null, sessionId: null };
const createSessionId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

let anonymous = new AbortController();
export const anonymousSignal = () => anonymous.signal;

const cancelAnonymous = () => {
  anonymous.abort();
  anonymous = new AbortController();
};

const readStoredSession = (): {
  jwtToken: IJwtToken | null;
  sessionId?: string | null;
} | null => {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? (JSON.parse(stored)?.state ?? null) : null;
  } catch {
    return null;
  }
};

const ownsStorage = (sessionId: string | null, stored = readStoredSession()) =>
  !!sessionId && !!stored?.jwtToken && stored.sessionId === sessionId;

let clearLocalSession: () => void;

const createUserStore: StateCreator<
  IUserStore,
  [],
  [["zustand/persist", IUserStore]]
> = (setLocal, get, api) => {
  clearLocalSession = () => setLocal(loggedOut);
  return persist<IUserStore>(
    (set) => ({
      ...loggedOut,
      setUser: (user) => {
        if (syncStoredSession()) set({ user });
      },
      setJwtToken: (jwtToken) => {
        cancelAnonymous();
        set({ user: defaultUser, jwtToken, sessionId: createSessionId() });
      },
      renewJwtToken: (jwtToken) => {
        if (syncStoredSession()) set({ jwtToken });
      },
      logout: (reason) => {
        if (reason !== "expired") cancelAnonymous();
        if (ownsStorage(get().sessionId)) set(loggedOut);
        else clearLocalSession();
      },
    }),
    { name: STORAGE_KEY, storage: createJSONStorage(() => localStorage) },
  )(setLocal, get, api);
};

export const useUserStore = create(createUserStore);

const upgradeLegacySession = () => {
  const initial = useUserStore.getState();
  if (!initial.jwtToken || initial.sessionId) return;
  const stored = readStoredSession();
  if (
    stored &&
    !("sessionId" in stored) &&
    stored.jwtToken?.accessToken === initial.jwtToken.accessToken &&
    stored.jwtToken.expiresAt === initial.jwtToken.expiresAt
  ) {
    useUserStore.setState({ sessionId: createSessionId() });
  } else {
    clearLocalSession();
  }
};

upgradeLegacySession();

export const syncStoredSession = () => {
  const { jwtToken, sessionId } = useUserStore.getState();
  if (!jwtToken) return false;
  if (ownsStorage(sessionId)) return true;
  clearLocalSession();
  return false;
};

export const expireStoredSession = () => {
  const { jwtToken, sessionId, logout } = useUserStore.getState();
  const stored = readStoredSession();
  if (
    jwtToken &&
    ownsStorage(sessionId, stored) &&
    stored?.jwtToken?.accessToken === jwtToken.accessToken &&
    stored.jwtToken.expiresAt === jwtToken.expiresAt
  )
    logout("expired");
  else clearLocalSession();
};

if (typeof window !== "undefined") {
  window.addEventListener("storage", ({ key }) => {
    if (key === STORAGE_KEY || key === null) syncStoredSession();
  });
}
