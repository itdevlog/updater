/**
 * The `Inst ...` simulation format is shared with server discovery. Task 8
 * owns the parser; this module exposes it at the apt update boundary without
 * duplicating the annotation/security-source handling.
 */
export { parseAptSimulation } from "@/lib/discovery/parsers/apt";
