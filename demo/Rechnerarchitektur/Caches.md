# Caches

Kleiner, schneller Speicher zwischen Prozessor und Hauptspeicher. Skript: [[Speicherhierarchie.pdf]], Markierungen in [[Speicherhierarchie highlights]].

- Räumliche Lokalität >> Benachbarte Adressen werden bald gebraucht
- Zeitliche Lokalität >> Dieselbe Adresse wird bald wieder gebraucht
- Teile einer Adresse im Cache >>1.
  - Tag
  - Index
  - Offset
- Offset-Bits bei Blöcken von 64 Byte >> 6
- Direkt abgebildeter Cache >> Jeder Block hat genau einen möglichen Platz
- Vollassoziativer Cache >> Jeder Block kann überall liegen
- Die drei Arten von Fehlzugriffen >>>
  - Compulsory: der erste Zugriff auf einen Block
  - Capacity: der Cache ist zu klein
  - Conflict: zu viele Blöcke auf demselben Platz
- Write-back >> Geänderte Blöcke werden erst beim Verdrängen in den Speicher geschrieben
- Write-through >> Jeder Schreibzugriff geht sofort auch in den Speicher
- Mittlere Zugriffszeit >> $t_{\text{hit}} + p_{\text{miss}} \cdot t_{\text{penalty}}$
- LRU verdrängt den Block, der {{am längsten nicht benutzt}} wurde.

| Stufe | Größe | Zugriff |
| --- | --- | --- |
| L1 | 32 KiB | 4 Takte |
| L2 | 1 MiB | 14 Takte |
| L3 | 32 MiB | 50 Takte |
