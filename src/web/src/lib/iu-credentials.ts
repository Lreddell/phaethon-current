import { invoke } from "@/lib/core";

export type IuCredentialsStatus = {
  saved: boolean;
  username: string | null;
  autoFill: boolean;
  updatedAt: number | null;
};

export const getIuCredentials = () => invoke<IuCredentialsStatus>("iu_credentials_get");

export const saveIuCredentials = (input: { username: string; password?: string; autoFill?: boolean }) =>
  invoke<IuCredentialsStatus>("iu_credentials_set", input);

export const setIuAutoFill = (autoFill: boolean) => invoke<IuCredentialsStatus>("iu_credentials_set", { autoFill });

export const clearIuCredentials = () => invoke<IuCredentialsStatus>("iu_credentials_clear");

export const fillActiveIuSignIn = () => invoke<{ filled: boolean; submitted: boolean }>("iu_credentials_fill_active");
