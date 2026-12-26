/** Four ports: the usual ones, or four in a row from TOKAMAQ_E2E_PORT so two checkouts can test at once. */
const first = process.env.TOKAMAQ_E2E_PORT === undefined ? undefined : Number(process.env.TOKAMAQ_E2E_PORT);
if (first !== undefined && (!Number.isInteger(first) || first < 1024 || first > 65532))
  throw new Error("TOKAMAQ_E2E_PORT must be a port from 1024 to 65532; the three after it are used too.");
export const browserPorts = first === undefined
  ? { preview: 1420, secondPreview: 1421, local: 43123, hosted: 43124 }
  : { preview: first, secondPreview: first + 1, local: first + 2, hosted: first + 3 };
