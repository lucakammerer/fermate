# Zahlendarstellung

- Zweierkomplement: Wie negiert man? >> Alle Bits umdrehen, dann 1 addieren
- Wertebereich bei 8 Bit im Zweierkomplement >> −128 bis 127
- Wertebereich bei $n$ Bit im Zweierkomplement >> $-2^{n-1}$ bis $2^{n-1} - 1$
- Größte vorzeichenlose Zahl mit $n$ Bit >> $2^n - 1$
- `0b1010_1111` in Hexadezimal >> `0xAF`
- Überlauf bei Addition mit Vorzeichen >> Gleiche Vorzeichen, aber das Ergebnis hat ein anderes
- Little Endian >> Das niederwertigste Byte steht an der kleinsten Adresse
- Aufbau eines `float` nach IEEE 754 >>>
  - 1 Bit Vorzeichen
  - 8 Bit Exponent mit Bias 127
  - 23 Bit Mantisse
- $0{,}1$ ist als `float` {{nicht genau}} darstellbar.

```c
int x = -1;
unsigned y = x; // 0xFFFFFFFF bei 32 Bit
```
