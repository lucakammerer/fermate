# Caches

Small, fast memory between the processor and main memory. Slides: [[Memory Hierarchy.pdf]], marks in [[Memory Hierarchy highlights]].

- Spatial locality >> Nearby addresses are needed soon
- Temporal locality >> The same address is needed again soon
- Parts of an address in a cache >>1.
  - Tag
  - Index
  - Offset
- Offset bits with blocks of 64 bytes >> 6
- Direct-mapped cache >> Each block has exactly one possible place
- Fully associative cache >> Each block can be anywhere
- The three kinds of misses >>>
  - Compulsory: the first access to a block
  - Capacity: the cache is too small
  - Conflict: too many blocks in the same place
- Write-back >> Changed blocks are written to memory only when they are evicted
- Write-through >> Every write goes to memory at once as well
- Average access time >> $t_{\text{hit}} + p_{\text{miss}} \cdot t_{\text{penalty}}$
- LRU evicts the block that was {{not used for the longest time}}.

| Level | Size | Access |
| --- | --- | --- |
| L1 | 32 KiB | 4 cycles |
| L2 | 1 MiB | 14 cycles |
| L3 | 32 MiB | 50 cycles |
