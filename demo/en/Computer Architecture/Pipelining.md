# Pipelining

- The five stages of the classic pipeline >>1.
  - IF: fetch the instruction
  - ID: decode it and read the registers
  - EX: compute
  - MEM: access memory
  - WB: write the result back
- Data hazard >> An instruction needs a result that is not ready yet
- Control hazard >> After a branch it is not yet known which instruction comes next
- Structural hazard >> Two instructions need the same unit in the same cycle
- Forwarding >> A result goes straight to the next computation, without the detour through the registers
- Why is forwarding not always enough after a `lw`? >> The value is only there after MEM, so one stall cycle remains
- Cycles for $n$ instructions with $k$ stages and no stalls >> $k + n - 1$
- A pipeline increases the {{throughput}}, it does not make a single instruction faster.

More about memory access in [[Caches]].
