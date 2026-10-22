---
tags: [linear-algebra, lecture]
lecture: 1
---
# Vector Spaces

A ==**vector space**== over a field $K$ is a set $V$ with an addition and a scalar multiplication that satisfy eight axioms. Linear maps between them are in [[02 Linear Maps]].

- Vector space :: A set $V$ over a field $K$ that is closed under addition and scalar multiplication and satisfies the eight axioms ^g-g9pfwp
- Axioms of a vector space >>>
  - $(V, +)$ is an abelian group
  - $\lambda(\mu v) = (\lambda\mu) v$
  - $1 \cdot v = v$
  - Distributivity in both arguments
- Subspace criterion >> $U \neq \emptyset$ and $\lambda u + \mu w \in U$ for all $u, w \in U$ and $\lambda, \mu \in K$ ^g-16gmrd
- Linear independence
  - Definition ;; $\sum_i \lambda_i v_i = 0 \Rightarrow \lambda_i = 0$ for all $i$
  - Test for $n$ vectors in $K^n$ ;; $\det(v_1, \dots, v_n) \neq 0$ ^g-51pe0p
- A basis is a {{linearly independent}} {{generating set}} of $V$. ^g-dwu137
- Dimension of $V$ >> Number of vectors in any basis of $V$ ^g-zku7bd
- $\dim(U + W)$ >> $\dim U + \dim W - \dim(U \cap W)$ ^g-7sqxfi
- Span of $v_1, \dots, v_k$ <> $\{\sum_i \lambda_i v_i \mid \lambda_i \in K\}$ ^g-ecpvuc
- Steinitz exchange lemma >> If $v_1, \dots, v_r$ are independent and $w_1, \dots, w_n$ generate $V$, then $r \le n$ and $r$ of the $w_i$ can be replaced by the $v_i$ ^g-nniuud

## Examples
- $K^n$, the polynomials $K[x]$ and the matrices $K^{m \times n}$ #example
- The solution set of a homogeneous linear system is a subspace of $K^n$.
- Is $\{(x, y) \mid x + y = 1\}$ a subspace? >> No, it does not contain $0$ ^g-lau176
