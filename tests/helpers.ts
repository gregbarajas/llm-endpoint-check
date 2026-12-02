import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readSse, type SseEvent, type SseStats } from "../src/sse.js";
import { StreamAssembler } from "../src/stream-assembler.js";

export function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", name)));
}

/** Yield `bytes` in slices of `size` bytes, like a network delivering small reads. */
export async function* inChunks(bytes: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < bytes.length; i += size) yield bytes.slice(i, i + size);
}

export async function collectSse(
  bytes: Uint8Array,
  chunkSize = bytes.length,
): Promise<{ events: SseEvent[]; stats: SseStats }> {
  const stats: SseStats = { comments: 0, unterminated: false };
  const events: SseEvent[] = [];
  for await (const event of readSse(inChunks(bytes, chunkSize), stats)) events.push(event);
  return { events, stats };
}

export async function assembleFixture(name: string, chunkSize?: number) {
  const { events, stats } = await collectSse(fixtureBytes(name), chunkSize);
  const assembler = new StreamAssembler();
  for (const event of events) assembler.push(event.data);
  return { result: assembler.result(), stats };
}
