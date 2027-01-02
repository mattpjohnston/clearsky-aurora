import type { Snapshot } from "../sky";
import type { Location } from "./locations.js";
export const H: number;
export function sun(lat: number, lon: number, date: number): number;
export function isIsoHour(value: string | null | undefined): boolean;
export function formatHour(time: number, iso: boolean): string;
type Reading = {
  time: number;
  aurora: number;
  dark: number;
  cloud: number;
  moon: number;
  visible: number;
};
export function read(data: Snapshot, lat: number, lon: number, h: number, replay: boolean): Reading;
export function date(t: number): string;
export function time(t: number): string;
export function stamp(t: number): string;
type Outlook = { label: string; location: Location; night: [number, number] | null } & (
  | { clear: Reading; pin: Location; title: string }
  | { clear?: never; pin?: never; title?: never }
);
export function placeOutlook(
  data: Snapshot,
  pin: Location,
  start?: number,
): Outlook & { peak?: never; summary?: never };
export function linkedPlace(params: URLSearchParams): Location | undefined;
export function linkedHour(params: URLSearchParams, start: number, remaining?: number): number | null;
export function verdict(row: Reading): string;
export function ukOutlook(data: Snapshot): Outlook & { peak: number; summary: string };
export function nightPeriod(start: number): { hours: number; noon: number };
export function clearHour(row: Reading): boolean;
export function activity(kp: number): string;
export function cloudUpdates(
  data: Snapshot,
  pin: Location,
): { local: number | null | undefined; newest: number | null | undefined };
export function freshness(data: Snapshot, now: number, windTime?: number): { stale: boolean; label: string };
