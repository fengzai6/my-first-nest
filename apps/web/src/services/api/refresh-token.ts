import { syncStoredSession, useUserStore } from "@/stores/user";
import axios from "axios";
import { CredentialError } from "fzkit/session";
import type { ILoginResponse } from "../dtos/auth";
import { getTokenSubject } from "./token-subject";

const http = axios.create({
  baseURL: "/api",
  timeout: 1000 * 10,
});

export const RefreshToken = async (signal: AbortSignal) => {
  const previous = useUserStore.getState().jwtToken;
  const subject = previous && getTokenSubject(previous.accessToken);
  if (!subject || !syncStoredSession()) {
    throw new CredentialError("expired", "无法确认当前登录身份");
  }
  const { data } = await http.post<ILoginResponse>(
    "/auth/refresh-token",
    undefined,
    { signal },
  );
  if (
    typeof data?.accessToken !== "string" ||
    getTokenSubject(data.accessToken) !== subject ||
    !Number.isFinite(data.expiresAt)
  ) {
    throw new CredentialError("expired", "刷新凭据与当前登录不匹配");
  }
  return data;
};
