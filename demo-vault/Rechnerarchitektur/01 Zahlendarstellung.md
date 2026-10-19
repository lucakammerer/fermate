---
tags: [era, vorlesung]
---
# Zahlendarstellung

- Zweierkomplement von $x$ mit $n$ Bit >> $2^n - x$, also alle Bits invertieren und $1$ addieren ^g-othsd2
- Wertebereich im Zweierkomplement mit $n$ Bit >> $[-2^{n-1}, 2^{n-1} - 1]$ ^g-dd8egk
- Hexadezimal `0x2A` <> Dezimal $42$ ^g-ognvka
- Überlauf bei Addition im Zweierkomplement ;; beide Operanden haben dasselbe Vorzeichen, das Ergebnis ein anderes ^g-r2dqim
- IEEE 754 Single Precision >>>
	- 1 Bit Vorzeichen
	- 8 Bit Exponent mit Bias 127
	- 23 Bit Mantisse mit impliziter führender 1
- Bias bei IEEE 754 Double Precision >> $1023$ ^g-xymw5r
- NaN :: Exponent alle Bits $1$, Mantisse ungleich $0$ ^g-rqir89
- Die Zahl $0.1$ ist im Binärsystem {{nicht exakt darstellbar}}.
- Big Endian <> höchstwertiges Byte an der niedrigsten Adresse ^g-1fzdpc
- Little Endian <> niedrigstwertiges Byte an der niedrigsten Adresse ^g-od0e0x
