---
tags: [linear-algebra, lecture]
lecture: 4
---
# Determinants

- Determinant of a $2 \times 2$ matrix >> $\det \begin{pmatrix} a & b \\ c & d \end{pmatrix} = ad - bc$
- $\det(AB)$ >> $\det A \cdot \det B$
- $\det(A^T)$ >> $\det A$ ^g-x4cc5k
- $A$ is invertible if and only if {{$\det A \neq 0$}}.
- Effect of row operations on the determinant >>> ^g-q0nkws
  - Swapping two rows flips the sign
  - Scaling a row by $\lambda$ scales the determinant by $\lambda$
  - Adding a multiple of a row keeps the determinant
- Laplace expansion along row $i$ >> $\det A = \sum_j (-1)^{i+j} a_{ij} \det A_{ij}$
- Cramer's rule >> $x_i = \det A_i / \det A$ where $A_i$ has column $i$ replaced by $b$ ^g-xcd3ei
- Determinant of a triangular matrix >> Product of the diagonal entries

$$
\det(A^{-1}) = \frac{1}{\det A}
$$

```python
import numpy as np
# compare: a >> b is a shift here, not a card
print(np.linalg.det(np.eye(3)) >> 0 if False else 1)
```
