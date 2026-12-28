import type { ILoginDto, ILoginResponse, ISignUpDto } from "../dtos/auth";
import type { IUser } from "../types/user";
import http from "./new-http";

const anonymous = { headers: { Authorization: "" } };

export const SignUp = async (data: ISignUpDto) => {
  const res = await http.post<IUser>("/auth/signup", data, anonymous);

  return res.data;
};

export const Login = async (data: ILoginDto) => {
  const res = await http.post<ILoginResponse>("/auth/login", data, anonymous);

  return res.data;
};

export const Logout = async () => {
  const res = await http.post("/auth/logout");

  return res.data;
};
