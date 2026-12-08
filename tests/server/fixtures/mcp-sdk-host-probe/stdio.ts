import { createInterface } from "node:readline";
import { dispatch } from "./protocol";

console.log(process.pid);
for await (const line of createInterface({ input: process.stdin })) {
  const result = dispatch(JSON.parse(line));
  if (result) console.log(JSON.stringify(result));
}
