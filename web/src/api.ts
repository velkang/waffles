import type { Draw } from "./raise/raffle";
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error ?? "Could not load the latest data");
  return data as T;
}
export interface Config {
  network: "devnet" | "localnet";
  programId: string;
  upgradeAuthority: string | null;
  incentivesVault: string;
  genesisHash: string;
  configured: boolean;
}
export const api = {
  config: () => request<Config>("/v1/config"),
  draws: () => request<{ draws: Draw[] }>("/v1/raffle/draws"),
};
