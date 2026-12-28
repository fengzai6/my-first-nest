import axios from "axios";
import type { ILoginResponse } from "../dtos/auth";

const http = axios.create({
  baseURL: "/api",
  timeout: 1000 * 10,
});

export const RefreshToken = async (signal: AbortSignal) => {
  const { data } = await http.post<ILoginResponse>(
    "/auth/refresh-token",
    undefined,
    { signal },
  );
  if (
    typeof data?.accessToken !== "string" ||
    !data.accessToken.trim() ||
    !Number.isFinite(data.expiresAt)
  ) {
    throw new Error("刷新凭据响应格式无效");
  }
  return data;
};
