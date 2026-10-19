---
tags: [era, vorlesung]
---
# Pipelining

- Die fünf Stufen der klassischen RISC-Pipeline >>1.
  - IF, Instruction Fetch
  - ID, Instruction Decode
  - EX, Execute
  - MEM, Memory Access
  - WB, Write Back
- Strukturhazard ;; zwei Befehle brauchen gleichzeitig dieselbe Ressource
- Datenhazard ;; ein Befehl braucht ein Ergebnis, das noch nicht geschrieben ist
- Kontrollhazard ;; das Sprungziel ist noch nicht bekannt
- Forwarding >> Ergebnis wird direkt aus einer späteren Stufe an die EX-Stufe weitergeleitet
- Load-Use-Hazard >> Auch mit Forwarding ist ein Stall von einem Takt nötig
- Speedup einer idealen Pipeline mit $k$ Stufen >> $k$
- Branch Prediction reduziert {{Kontrollhazards}}.