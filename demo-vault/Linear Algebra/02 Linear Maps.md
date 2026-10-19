---
tags: [linear-algebra, lecture]
lecture: 2
---
# Linear Maps

Builds on [[01 Vector Spaces]]. A map $f: V \to W$ is **linear** if $f(\lambda u + \mu v) = \lambda f(u) + \mu f(v)$.

- Linear map :: $f(\lambda u + \mu v) = \lambda f(u) + \mu f(v)$ for all $u, v$ and scalars $\lambda, \mu$ ^g-z7paas
- Kernel of $f$ <> $\ker f = \{v \in V \mid f(v) = 0\}$ ^g-6omuj6
- Image of $f$ <> $\operatorname{im} f = \{f(v) \mid v \in V\}$
- Rank-nullity theorem >> $\dim V = \dim \ker f + \dim \operatorname{im} f$ ^g-sqiz1v
- $f$ is injective if and only if {{$\ker f = \{0\}$}}. ^g-m4pal0
- Isomorphism
  - Definition ;; a bijective linear map
  - Criterion for $\dim V = \dim W < \infty$ ;; injective, surjective and bijective are equivalent ^g-rz2lqi
- Matrix of $f$ with respect to bases $B$ and $C$ >> The columns are the coordinates of $f(b_j)$ in the basis $C$
- Change of basis formula >> $M_{C'}^{B'}(f) = T_{C'}^{C} \, M_C^B(f) \, T_B^{B'}$
- Three ways to compute the rank of a matrix >>1.
  - Row echelon form and count the nonzero rows
  - Maximal number of independent columns
  - Largest nonzero minor

| Property | Injective | Surjective |
| --- | --- | --- |
| Kernel | $\{0\}$ | any |
| Image | any | $W$ |

Related: ![[01 Vector Spaces#Examples]]
