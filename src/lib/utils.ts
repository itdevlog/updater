import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export { assertSafeAbsolutePath, shellQuote } from "@/lib/domain/command";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
