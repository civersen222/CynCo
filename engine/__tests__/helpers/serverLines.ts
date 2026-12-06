/** Lines llama-server writes, as the process manager reads them (`observeServerLine`). */

/** llama-server's timing line of a finished task. */
export const evalTimingLine = (tokens: number, tokPerSec: number) =>
  `37.50.610.116 I slot print_timing: id  0 | task 777 |        eval time =  174876.08 ms /   ${tokens} tokens (  338.25 ms per token,     ${tokPerSec.toFixed(2)} tokens per second)`
