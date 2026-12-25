// what compilers call on their own, for tools/arm/armtest.c
typedef unsigned u32; typedef unsigned long long u64; typedef __SIZE_TYPE__ sz;
void *memcpy(void *d, const void *s, sz n) { char *a = d; const char *b = s; while (n--) *a++ = *b++; return d; }
void *memset(void *d, int v, sz n) { char *a = d; while (n--) *a++ = v; return d; }
void *memmove(void *d, const void *s, sz n) { char *a = d; const char *b = s; if (a < b) while (n--) *a++ = *b++; else while (n--) a[n] = b[n]; return d; }
void __aeabi_memcpy(void *d, const void *s, sz n) { memcpy(d, s, n); } void __aeabi_memcpy4(void *d, const void *s, sz n) { memcpy(d, s, n); } void __aeabi_memcpy8(void *d, const void *s, sz n) { memcpy(d, s, n); }
void __aeabi_memset(void *d, sz n, int v) { memset(d, v, n); } void __aeabi_memclr(void *d, sz n) { memset(d, 0, n); } void __aeabi_memclr4(void *d, sz n) { memset(d, 0, n); } void __aeabi_memclr8(void *d, sz n) { memset(d, 0, n); }
u64 __aeabi_llsl(u64 v, int n) { u32 l = (u32)v, h = (u32)(v >> 32); if (n >= 32) { h = n > 63 ? 0 : l << (n - 32); l = 0; } else if (n) { h = h << n | l >> (32 - n); l <<= n; } return (u64)h << 32 | l; }
u64 __aeabi_llsr(u64 v, int n) { u32 l = (u32)v, h = (u32)(v >> 32); if (n >= 32) { l = h >> (n - 32); h = 0; } else if (n) { l = l >> n | h << (32 - n); h >>= n; } return (u64)h << 32 | l; }
u64 __aeabi_lasr(u64 v, int n) { u32 l = (u32)v; int h = (int)(v >> 32); if (n >= 32) { l = h >> (n - 32); h >>= 31; } else if (n) { l = l >> n | (u32)h << (32 - n); h >>= n; } return (u64)(u32)h << 32 | l; }
float sqrtf(float v) { __asm__("vsqrt.f32 %0, %0" : "+t"(v)); return v; }
double sqrt(double v) { __asm__("vsqrt.f64 %P0, %P0" : "+w"(v)); return v; }
