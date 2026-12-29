# Numbers

- Two's complement: how do you negate? >> Flip all bits, then add 1
- Range of 8 bits in two's complement >> −128 to 127
- Range of $n$ bits in two's complement >> $-2^{n-1}$ to $2^{n-1} - 1$
- Largest unsigned number with $n$ bits >> $2^n - 1$
- `0b1010_1111` in hexadecimal >> `0xAF`
- Overflow when adding signed numbers >> Both have the same sign, but the result has the other one
- Little endian >> The least significant byte is at the lowest address
- Layout of a `float` in IEEE 754 >>>
  - 1 sign bit
  - 8 exponent bits with bias 127
  - 23 mantissa bits
- $0.1$ {{cannot be stored exactly}} as a `float`.

```c
int x = -1;
unsigned y = x; // 0xFFFFFFFF with 32 bits
```
