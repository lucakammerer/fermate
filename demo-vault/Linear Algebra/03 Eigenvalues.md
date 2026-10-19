---
tags: [linear-algebra, lecture]
lecture: 3
---
# Eigenvalues

Eigenvalues decide whether a matrix can be diagonalized. Exam relevant, see [[course]].

- Eigenvalue :: $\lambda \in K$ with $Av = \lambda v$ for some $v \neq 0$
- Eigenspace of $\lambda$ >> $E_\lambda = \ker(A - \lambda I)$
- Characteristic polynomial >> $\chi_A(t) = \det(tI - A)$
- The eigenvalues of $A$ are the {{roots of $\chi_A$}}.
- Algebraic multiplicity ;; multiplicity of $\lambda$ as a root of $\chi_A$
- Geometric multiplicity ;; $\dim E_\lambda$
- geometric multiplicity {{$\le$}} algebraic multiplicity

## Diagonalization

- $A$ is diagonalizable >>>
  - $\chi_A$ splits into linear factors
  - geometric equals algebraic multiplicity for every eigenvalue
- Eigenvectors to distinct eigenvalues are {{linearly independent}}.
- Spectral theorem >> Every real symmetric matrix is orthogonally diagonalizable
- Trace of $A$ >> Sum of the eigenvalues with algebraic multiplicity
- $\det A$ >> Product of the eigenvalues with algebraic multiplicity
- Diagonalize $A$ >>1.
  - Compute $\chi_A$ and its roots
  - Compute a basis of each eigenspace
  - Put the eigenvectors as columns into $S$, then $S^{-1} A S = D$
