# Eigenvalues

An eigenvector stays on the same line under $A$.

![[Eigenvector.svg]]

- Eigenvalue >> factor λ by which A scales the eigenvector
  - A v = λ v with v ≠ 0
- On the diagonal of a diagonal matrix
- See [[Vector Spaces]]

## Finding them

- How do you find eigenvalues? >> Zeros of $\det(A - \lambda I)$
- Eigenspace of $\lambda$ >> $\ker(A - \lambda I)$
- Sum of all eigenvalues >> Trace of $A$, counted with multiplicity
- Product of all eigenvalues >> $\det A$, counted with multiplicity

$$
\det \begin{pmatrix} 2 - \lambda & 1 \\ 1 & 2 - \lambda \end{pmatrix} = (\lambda - 1)(\lambda - 3)
$$

## Diagonalizing

- When is $A$ diagonalizable? >> When there is a basis of eigenvectors
- Eigenvectors of different eigenvalues are {{linearly independent}}.
- Geometric multiplicity >> Dimension of the eigenspace, at most the algebraic multiplicity
- Real symmetric matrices only have {{real}} eigenvalues.
