---
tags: [era, vorlesung, speicher]
---
# Caches

- Zeitliche Lokalität :: kürzlich genutzte Daten werden bald wieder genutzt
- Räumliche Lokalität :: Daten in der Nähe genutzter Daten werden bald genutzt
- Adressaufteilung bei einem Cache >>>
  - Tag
  - Index
  - Offset
- Anzahl Offset-Bits bei 64 Byte Blöcken >> $6$
- Direkt abgebildeter Cache ;; jeder Block hat genau einen möglichen Platz
- Vollassoziativer Cache ;; jeder Block kann überall liegen
- Die drei Arten von Cache-Misses >>1.
  - Compulsory Miss
  - Capacity Miss
  - Conflict Miss
- Write-Back <> Änderungen werden erst beim Verdrängen in den Speicher geschrieben
- Write-Through <> Jeder Schreibzugriff geht sofort auch in den Speicher
- Durchschnittliche Zugriffszeit (AMAT) >> $t_{hit} + p_{miss} \cdot t_{penalty}$
- LRU steht für {{Least Recently Used}}.

| Stufe | Typische Größe | Latenz |
| --- | --- | --- |
| L1 | 32 KiB | 4 Takte |
| L2 | 1 MiB | 12 Takte |
| L3 | 32 MiB | 40 Takte |
