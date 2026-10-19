---
tags: [era, vorlesung]
---
# Zahlendarstellung

- Zweierkomplement von $x$ mit $n$ Bit >> $2^n - x$, also alle Bits invertieren und $1$ addieren
- Wertebereich im Zweierkomplement mit $n$ Bit >> $[-2^{n-1}, 2^{n-1} - 1]$
- Hexadezimal `0x2A` <> Dezimal $42$
- Überlauf bei Addition im Zweierkomplement ;; beide Operanden haben dasselbe Vorzeichen, das Ergebnis ein anderes
- IEEE 754 Single Precision >>>
	- 1 Bit Vorzeichen
	- 8 Bit Exponent mit Bias 127
	- 23 Bit Mantisse mit impliziter führender 1
- Bias bei IEEE 754 Double Precision >> $1023$
- NaN :: Exponent alle Bits $1$, Mantisse ungleich $0$
- Die Zahl $0.1$ ist im Binärsystem {{nicht exakt darstellbar}}.
- Big Endian <> höchstwertiges Byte an der niedrigsten Adresse
- Little Endian <> niedrigstwertiges Byte an der niedrigsten Adresse
