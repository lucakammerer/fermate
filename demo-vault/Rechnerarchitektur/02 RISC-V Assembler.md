---
tags: [era, vorlesung, assembler]
---
# RISC-V Assembler

Register und Befehlsformate. Siehe [[03 Caches]] für Speicherzugriffe.

- `x0` ;; immer $0$, Schreibzugriffe werden ignoriert ^g-3jecej
- `ra` >> Return Address, Register `x1` ^g-zhix1c
- `sp` >> Stack Pointer, Register `x2` ^g-30zkki
- Befehlsformate von RV32I >>1.
	- R-Typ für Register-Register
	- I-Typ für Immediate und Loads
	- S-Typ für Stores
	- B-Typ für Branches
	- U-Typ für `lui` und `auipc`
	- J-Typ für `jal`
- `addi x5, x0, 42` >> lädt $42$ in Register `x5`
- Caller-saved Register :: `t0` bis `t6` und `a0` bis `a7` ^g-dmj72z
- Callee-saved Register :: `s0` bis `s11` ^g-h2tnx2
- Pseudo-Befehl `li` wird übersetzt in {{`lui` und `addi`}}. ^g-ybxufv
- Warum ist das Immediate bei Branches um ein Bit verschoben? >> Sprungziele sind immer gerade, das niederwertigste Bit wäre stets $0$ ^g-xx9v5y

```asm
loop:
    addi t0, t0, -1   # t0 >> 1 wäre ein Shift, kein Kärtchen
    bnez t0, loop
```
