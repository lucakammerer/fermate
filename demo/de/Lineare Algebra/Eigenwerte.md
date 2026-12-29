# Eigenwerte

Ein Eigenvektor behält unter $A$ seine Richtung.

![[Eigenvektor.svg]]

- Eigenwert >> Faktor λ, um den A den Eigenvektor streckt
  - A v = λ v mit v ≠ 0
- Bei Diagonalmatrizen auf der Diagonale
- Siehe [[Vektorräume]]

## Berechnen

- Wie findet man Eigenwerte? >> Nullstellen von $\det(A - \lambda I)$
- Eigenraum zu $\lambda$ >> $\ker(A - \lambda I)$
- Summe aller Eigenwerte >> Spur von $A$, mit Vielfachheit gezählt
- Produkt aller Eigenwerte >> $\det A$, mit Vielfachheit gezählt

$$
\det \begin{pmatrix} 2 - \lambda & 1 \\ 1 & 2 - \lambda \end{pmatrix} = (\lambda - 1)(\lambda - 3)
$$

## Diagonalisieren

- Wann ist $A$ diagonalisierbar? >> Wenn es eine Basis aus Eigenvektoren gibt
- Eigenvektoren zu verschiedenen Eigenwerten sind {{linear unabhängig}}.
- Geometrische Vielfachheit >> Dimension des Eigenraums, höchstens so groß wie die algebraische
- Reelle symmetrische Matrizen haben nur {{reelle}} Eigenwerte.
