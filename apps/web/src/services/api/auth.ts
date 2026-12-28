import type { ILoginDto, ILoginResponse, ISignUpDto } from "../dtos/auth";
import type { IUser } from "../types/user";
import http, { anonymousSignal } from "./new-http";

const headers = { Authorization: "" };
let loginAttempt: AbortController | undefined;

export const SignUp = async (data: ISignUpDto) => {
  const res = await http.post<IUser>("/auth/signup", data, {
    headers,
    signal: anonymousSignal(),
  });

  return res.data;
};

export const Login = async (data: ILoginDto) => {
  loginAttempt?.abort();
  loginAttempt = new AbortController();
  const res = await http.post<ILoginResponse>("/auth/login", data, {
    headers,
    signal: AbortSignal.any([anonymousSignal(), loginAttempt.signal]),
  });

  return res.data;
};

export const Logout = async () => {
  const res = await http.post("/auth/logout");

  return res.data;
};
