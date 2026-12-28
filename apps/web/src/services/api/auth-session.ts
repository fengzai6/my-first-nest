import type { IJwtToken } from "@/services/types/token";
import { expireStoredSession, useUserStore } from "@/stores/user";
import { message } from "antd";
import axios from "axios";
import { createCredential, isCredentialError } from "fzkit/session";
import { RefreshToken } from "./refresh-token";

export const isLoginExpired = (error: unknown) =>
  isCredentialError(error, "expired") ||
  (axios.isAxiosError(error) && error.response?.status === 401);

export const createAuthSession = (initial: IJwtToken | null) => {
  const controller = new AbortController();
  const { signal } = controller;
  let persisted = initial;
  let expired = false;

  const credential = initial
    ? createCredential<IJwtToken>({
        store: {
          read: () => persisted,
          write: (value) => {
            if (signal.aborted) return;
            if (!value) {
              expired = true;
              expireStoredSession();
              return;
            }
            persisted = value;
            useUserStore.getState().renewJwtToken(value);
          },
        },
        refresh: () => RefreshToken(signal),
        resolve: ({ accessToken, expiresAt }) => ({
          token: accessToken,
          expiresAt,
        }),
        refreshBufferMs: import.meta.env.DEV ? 10_000 : 60_000,
        isExpired: isLoginExpired,
        onExpired: () => {
          if (!useUserStore.getState().jwtToken) {
            message.error("登录已过期，请重新登录");
          }
        },
      })
    : undefined;

  return {
    credential,
    signal,
    isExpired: () => expired,
    owns: (value: IJwtToken | null) => value === persisted,
    dispose: () => {
      controller.abort();
      return credential?.clear();
    },
  };
};
