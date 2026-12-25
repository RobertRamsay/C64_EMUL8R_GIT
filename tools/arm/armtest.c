// Checks the ARM emulation (src/core/mpe/arm.ts): the same functions are compiled for a Cortex-M7 and for
// the PC, and must give the same results. See tools/armtest.ts.
// On ARM the special instructions are used themselves; on the PC their meaning, written out in C.
#include <stdint.h>
typedef uint32_t u32; typedef int32_t i32; typedef uint64_t u64; typedef int64_t i64; typedef uint16_t u16; typedef int16_t i16; typedef uint8_t u8; typedef int8_t i8;
#ifdef __arm__
#define OP2(name, text) static inline u32 name(u32 a, u32 b) { u32 r; __asm__ volatile(text " %0, %1, %2" : "=r"(r) : "r"(a), "r"(b)); return r; }
#define OP1(name, text) static inline u32 name(u32 a) { u32 r; __asm__ volatile(text : "=r"(r) : "r"(a)); return r; }
#define OP3(name, text) static inline u32 name(u32 a, u32 b, u32 c) { u32 r; __asm__ volatile(text " %0, %1, %2, %3" : "=r"(r) : "r"(a), "r"(b), "r"(c)); return r; }
#define GEOP(name, text) static inline u32 name(u32 a, u32 b) { u32 r, s; __asm__ volatile(text " %0, %2, %3\n sel %1, %2, %3" : "=&r"(r), "=r"(s) : "r"(a), "r"(b)); return r ^ s * 31; }
#define PAIR(n) GEOP(s##n, "s" #n) GEOP(u##n, "u" #n) OP2(q##n, "q" #n) OP2(sh##n, "sh" #n) OP2(uq##n, "uq" #n) OP2(uh##n, "uh" #n)
#else
static i32 sx8(u32 v) { return (i8)v; } static i32 sx16(u32 v) { return (i16)v; }
static i32 sat(i64 v, i64 lo, i64 hi) { return (i32)(v < lo ? lo : v > hi ? hi : v); }
static u32 par(int what, int how, u32 a, u32 b) { // the parallel additions: 0 S, 1 Q, 2 SH, 4 U, 5 UQ, 6 UH
  int bytes = what == 0 || what == 4, n = bytes ? 4 : 2, w = bytes ? 8 : 16, u = how & 4, k = how & 3; u32 m = bytes ? 255 : 65535, out = 0, ge = 0;
  for (int i = 0; i < n; i++) {
    int j = what == 2 || what == 6 ? 1 - i : i; u32 xa = a >> i * w & m, xb = b >> j * w & m;
    i32 x = u ? (i32)xa : bytes ? sx8(xa) : sx16(xa), y = u ? (i32)xb : bytes ? sx8(xb) : sx16(xb), v;
    int sub = what == 4 || what == 5 || (what == 2 && i == 0) || (what == 6 && i == 1); v = sub ? x - y : x + y;
    if (k == 0) { int g = u ? (sub ? v >= 0 : v > (i32)m) : v >= 0; if (g) ge |= bytes ? 1u << i : 3u << i * 2; }
    else if (k == 1) v = u ? sat(v, 0, m) : sat(v, -(i32)(m / 2) - 1, m / 2); else v >>= 1;
    out |= ((u32)v & m) << i * w;
  }
  if (k) return out;
  u32 s = 0; for (int i = 0; i < 4; i++) s |= (ge >> i & 1 ? a : b) & 255u << i * 8; return out ^ s * 31;
}
#define PAIRC(n, w) static u32 s##n(u32 a, u32 b) { return par(w, 0, a, b); } static u32 u##n(u32 a, u32 b) { return par(w, 4, a, b); } static u32 q##n(u32 a, u32 b) { return par(w, 1, a, b); } \
 static u32 sh##n(u32 a, u32 b) { return par(w, 2, a, b); } static u32 uq##n(u32 a, u32 b) { return par(w, 5, a, b); } static u32 uh##n(u32 a, u32 b) { return par(w, 6, a, b); }
#endif
#ifdef __arm__
PAIR(add8) PAIR(add16) PAIR(asx) PAIR(sub8) PAIR(sub16) PAIR(sax)
OP2(qadd, "qadd") OP2(qsub, "qsub") OP2(qdadd, "qdadd") OP2(qdsub, "qdsub") OP2(usad8, "usad8") OP3(usada8, "usada8")
OP2(smulbb, "smulbb") OP2(smulbt, "smulbt") OP2(smultb, "smultb") OP2(smultt, "smultt") OP2(smulwb, "smulwb") OP2(smulwt, "smulwt")
OP3(smlabb, "smlabb") OP3(smlatt, "smlatt") OP3(smlawb, "smlawb") OP3(smlabt, "smlabt") OP2(smuad, "smuad") OP2(smuadx, "smuadx") OP2(smusd, "smusd") OP2(smusdx, "smusdx")
OP3(smlad, "smlad") OP3(smladx, "smladx") OP3(smlsd, "smlsd") OP3(smlsdx, "smlsdx") OP2(smmul, "smmul") OP2(smmulr, "smmulr") OP3(smmla, "smmla") OP3(smmlar, "smmlar") OP3(smmls, "smmls") OP3(smmlsr, "smmlsr")
OP1(rev16, "rev16 %0, %1") OP1(revsh, "revsh %0, %1") OP1(rbit, "rbit %0, %1") OP1(ssat9, "ssat %0, #9, %1, asr #3") OP1(usat7, "usat %0, #7, %1, lsl #2") OP1(ssat16, "ssat16 %0, #11, %1") OP1(usat16, "usat16 %0, #11, %1")
OP1(sxtb16r, "sxtb16 %0, %1, ror #8") OP1(uxtb16, "uxtb16 %0, %1") OP1(sxthr, "sxth %0, %1, ror #24") OP1(uxthr, "uxth.w %0, %1, ror #24")
static inline u32 rrx(u32 a) { u32 r; __asm__ volatile("movs %0, #1\n lsrs %0, %0, #1\n rrx %0, %1" : "=&r"(r) : "r"(a) : "cc"); return r; }
static inline u32 sxtab16(u32 a, u32 b) { u32 r; __asm__ volatile("sxtab16 %0, %1, %2, ror #16" : "=r"(r) : "r"(a), "r"(b)); return r; }
static inline u32 uxtab(u32 a, u32 b) { u32 r; __asm__ volatile("uxtab %0, %1, %2, ror #24" : "=r"(r) : "r"(a), "r"(b)); return r; }
static inline u32 sxtah(u32 a, u32 b) { u32 r; __asm__ volatile("sxtah %0, %1, %2, ror #24" : "=r"(r) : "r"(a), "r"(b)); return r; }
static inline u32 pkhbt(u32 a, u32 b) { u32 r; __asm__ volatile("pkhbt %0, %1, %2, lsl #5" : "=r"(r) : "r"(a), "r"(b)); return r; }
static inline u32 pkhtb(u32 a, u32 b) { u32 r; __asm__ volatile("pkhtb %0, %1, %2, asr #7" : "=r"(r) : "r"(a), "r"(b)); return r; }
#define LONG(name) static inline u64 name(u64 x, u32 a, u32 b) { u32 l = (u32)x, h = (u32)(x >> 32); __asm__ volatile(#name " %0, %1, %2, %3" : "+r"(l), "+r"(h) : "r"(a), "r"(b)); return (u64)h << 32 | l; }
LONG(umaal) LONG(smlalbb) LONG(smlaltt) LONG(smlalbt) LONG(smlald) LONG(smlaldx) LONG(smlsld) LONG(smlsldx) LONG(umlal) LONG(smlal)
#define FL(name, text) static inline u32 name(float a, float b) { u32 r; __asm__ volatile(text : "=t"(r) : "t"(a), "t"(b)); return r; }
FL(f2s, "vcvt.s32.f32 %0, %1") FL(f2u, "vcvt.u32.f32 %0, %1") FL(f2sr, "vcvtr.s32.f32 %0, %1") FL(fcvta, "vcvta.s32.f32 %0, %1") FL(fcvtm, "vcvtm.s32.f32 %0, %1") FL(fcvtp, "vcvtp.u32.f32 %0, %1") FL(fcvtn, "vcvtn.s32.f32 %0, %1")
static inline u32 d2s(double a) { u32 r; __asm__ volatile("vcvt.s32.f64 %0, %P1" : "=t"(r) : "w"(a)); return r; }
static inline u32 d2u(double a) { u32 r; __asm__ volatile("vcvt.u32.f64 %0, %P1" : "=t"(r) : "w"(a)); return r; }
#define FF1(name, text) static inline float name(float a) { float r; __asm__ volatile(text " %0, %1" : "=t"(r) : "t"(a)); return r; }
FF1(rinta, "vrinta.f32") FF1(rintm, "vrintm.f32") FF1(rintp, "vrintp.f32") FF1(rintz, "vrintz.f32") FF1(rintn, "vrintn.f32")
#define FF3(name) static inline float name(float x, float a, float b) { __asm__ volatile(#name ".f32 %0, %1, %2" : "+t"(x) : "t"(a), "t"(b)); return x; }
FF3(vmla) FF3(vmls) FF3(vnmla) FF3(vnmls) FF3(vfma) FF3(vfms) FF3(vfnma) FF3(vfnms)
#define DD3(name) static inline double name##d(double x, double a, double b) { __asm__ volatile(#name ".f64 %P0, %P1, %P2" : "+w"(x) : "w"(a), "w"(b)); return x; }
DD3(vmla) DD3(vnmls) DD3(vfma) DD3(vfnma)
static inline float tofix(float a) { __asm__ volatile("vcvt.s32.f32 %0, %0, #12" : "+t"(a)); return a; }
static inline float fromfix(float a) { __asm__ volatile("vcvt.f32.u16 %0, %0, #5" : "+t"(a)); return a; }
static inline u32 flags(u32 a, u32 b) { u32 r, s, t; __asm__ volatile("adds %0, %3, %4\n mrs %1, apsr\n adcs %0, %3\n sbcs %0, %4\n mrs %2, apsr" : "=&r"(r), "=&r"(s), "=&r"(t) : "r"(a), "r"(b) : "cc"); return r ^ s >> 28 ^ t >> 20 & 0xf00; }
static inline u32 fcmp(float a, float b) { u32 r; __asm__ volatile("vcmp.f32 %1, %2\n vmrs %0, fpscr" : "=r"(r) : "t"(a), "t"(b) : "cc"); return r >> 28; }
static inline u32 shc(u32 a, u32 n) { u32 r = 0, s; for (int k = 0; k < 4; k++) { u32 v; switch (k) {
  case 0: __asm__ volatile("lsls %0, %2, %3\n mrs %1, apsr" : "=&r"(v), "=&r"(s) : "r"(a), "r"(n) : "cc"); break; case 1: __asm__ volatile("lsrs %0, %2, %3\n mrs %1, apsr" : "=&r"(v), "=&r"(s) : "r"(a), "r"(n) : "cc"); break;
  case 2: __asm__ volatile("asrs %0, %2, %3\n mrs %1, apsr" : "=&r"(v), "=&r"(s) : "r"(a), "r"(n) : "cc"); break; default: __asm__ volatile("rors %0, %2, %3\n mrs %1, apsr" : "=&r"(v), "=&r"(s) : "r"(a), "r"(n) : "cc"); }
  if ((n & 255) == 0) s &= ~(1u << 29); r = r * 33 + v + (s >> 29); } return r; }
#else
#include <math.h>
PAIRC(add8, 0) PAIRC(add16, 1) PAIRC(asx, 2) PAIRC(sub8, 4) PAIRC(sub16, 5) PAIRC(sax, 6)
#define S32(v) sat(v, INT32_MIN, INT32_MAX)
#define B(v) ((i64)sx16(v))
#define T(v) ((i64)((i32)(v) >> 16))
static u32 qadd(u32 a, u32 b) { return S32((i64)(i32)a + (i32)b); } static u32 qsub(u32 a, u32 b) { return S32((i64)(i32)a - (i32)b); }
static u32 qdadd(u32 a, u32 b) { return S32((i64)(i32)a + S32(2 * (i64)(i32)b)); } static u32 qdsub(u32 a, u32 b) { return S32((i64)(i32)a - S32(2 * (i64)(i32)b)); }
static u32 usad8(u32 a, u32 b) { u32 r = 0; for (int i = 0; i < 32; i += 8) { i32 d = (i32)(a >> i & 255) - (i32)(b >> i & 255); r += d < 0 ? -d : d; } return r; } static u32 usada8(u32 a, u32 b, u32 c) { return usad8(a, b) + c; }
static u32 smulbb(u32 a, u32 b) { return B(a) * B(b); } static u32 smulbt(u32 a, u32 b) { return B(a) * T(b); } static u32 smultb(u32 a, u32 b) { return T(a) * B(b); } static u32 smultt(u32 a, u32 b) { return T(a) * T(b); }
static u32 smulwb(u32 a, u32 b) { return ((i64)(i32)a * B(b)) >> 16; } static u32 smulwt(u32 a, u32 b) { return ((i64)(i32)a * T(b)) >> 16; }
static u32 smlabb(u32 a, u32 b, u32 c) { return smulbb(a, b) + c; } static u32 smlatt(u32 a, u32 b, u32 c) { return smultt(a, b) + c; } static u32 smlabt(u32 a, u32 b, u32 c) { return smulbt(a, b) + c; } static u32 smlawb(u32 a, u32 b, u32 c) { return smulwb(a, b) + c; }
static u32 smuad(u32 a, u32 b) { return B(a) * B(b) + T(a) * T(b); } static u32 smuadx(u32 a, u32 b) { return B(a) * T(b) + T(a) * B(b); } static u32 smusd(u32 a, u32 b) { return B(a) * B(b) - T(a) * T(b); } static u32 smusdx(u32 a, u32 b) { return B(a) * T(b) - T(a) * B(b); }
static u32 smlad(u32 a, u32 b, u32 c) { return smuad(a, b) + c; } static u32 smladx(u32 a, u32 b, u32 c) { return smuadx(a, b) + c; } static u32 smlsd(u32 a, u32 b, u32 c) { return smusd(a, b) + c; } static u32 smlsdx(u32 a, u32 b, u32 c) { return smusdx(a, b) + c; }
#define P64(a, b) ((i64)(i32)(a) * (i32)(b))
static u32 smmul(u32 a, u32 b) { return P64(a, b) >> 32; } static u32 smmulr(u32 a, u32 b) { return ((u64)P64(a, b) + 0x80000000u) >> 32; } static u32 smmla(u32 a, u32 b, u32 c) { return ((u64)P64(a, b) + ((u64)c << 32)) >> 32; } static u32 smmlar(u32 a, u32 b, u32 c) { return ((u64)P64(a, b) + ((u64)c << 32) + 0x80000000u) >> 32; }
static u32 smmls(u32 a, u32 b, u32 c) { return (((u64)c << 32) - (u64)P64(a, b)) >> 32; } static u32 smmlsr(u32 a, u32 b, u32 c) { return (((u64)c << 32) - (u64)P64(a, b) + 0x80000000u) >> 32; }
static u32 rev16(u32 a) { return (a & 0xff00ff) << 8 | (a >> 8 & 0xff00ff); } static u32 revsh(u32 a) { return sx16((a & 255) << 8 | (a >> 8 & 255)); } static u32 rbit(u32 a) { u32 r = 0; for (int i = 0; i < 32; i++) r |= (a >> i & 1) << (31 - i); return r; }
static u32 ssat9(u32 a) { return sat((i32)a >> 3, -256, 255); } static u32 usat7(u32 a) { return sat((i32)(a << 2), 0, 127); } static u32 ssat16(u32 a) { return (sat(B(a), -1024, 1023) & 0xffff) | (u32)sat(T(a), -1024, 1023) << 16; } static u32 usat16(u32 a) { return sat(B(a), 0, 2047) | (u32)sat(T(a), 0, 2047) << 16; }
static u32 ror(u32 a, int n) { return n ? a >> n | a << (32 - n) : a; }
static u32 sxtb16r(u32 a) { a = ror(a, 8); return (sx8(a) & 0xffff) | (u32)sx8(a >> 16) << 16; } static u32 uxtb16(u32 a) { return a & 0xff00ff; } static u32 sxthr(u32 a) { return sx16(ror(a, 24)); } static u32 uxthr(u32 a) { return ror(a, 24) & 0xffff; } static u32 rrx(u32 a) { return a >> 1 | 0x80000000u; }
static u32 sxtab16(u32 a, u32 b) { b = ror(b, 16); return ((a + sx8(b)) & 0xffff) | ((a >> 16) + sx8(b >> 16)) << 16; } static u32 uxtab(u32 a, u32 b) { return a + (b >> 24); } static u32 sxtah(u32 a, u32 b) { return a + sx16(ror(b, 24)); }
static u32 pkhbt(u32 a, u32 b) { return (a & 0xffff) | ((b << 5) & 0xffff0000u); } static u32 pkhtb(u32 a, u32 b) { return (a & 0xffff0000u) | (((i32)b >> 7) & 0xffff); }
static u64 umaal(u64 x, u32 a, u32 b) { return (u64)a * b + (u32)x + (x >> 32); } static u64 smlalbb(u64 x, u32 a, u32 b) { return x + B(a) * B(b); } static u64 smlaltt(u64 x, u32 a, u32 b) { return x + T(a) * T(b); } static u64 smlalbt(u64 x, u32 a, u32 b) { return x + B(a) * T(b); }
static u64 smlald(u64 x, u32 a, u32 b) { return x + B(a) * B(b) + T(a) * T(b); } static u64 smlaldx(u64 x, u32 a, u32 b) { return x + B(a) * T(b) + T(a) * B(b); } static u64 smlsld(u64 x, u32 a, u32 b) { return x + B(a) * B(b) - T(a) * T(b); } static u64 smlsldx(u64 x, u32 a, u32 b) { return x + B(a) * T(b) - T(a) * B(b); }
static u64 umlal(u64 x, u32 a, u32 b) { return x + (u64)a * b; } static u64 smlal(u64 x, u32 a, u32 b) { return x + P64(a, b); }
static u32 dint(double v, int sg) { return v != v ? 0 : sg ? (v >= 2147483647.0 ? 0x7fffffff : v <= -2147483648.0 ? 0x80000000u : (u32)(i32)v) : v >= 4294967295.0 ? 0xffffffffu : v <= 0 ? 0 : (u32)v; }
static u32 f2s(float a, float b) { return dint(a, 1); } static u32 f2u(float a, float b) { return dint(a, 0); } static u32 f2sr(float a, float b) { return dint(rint(a), 1); } static u32 fcvta(float a, float b) { return dint(round(a), 1); } static u32 fcvtm(float a, float b) { return dint(floor(a), 1); } static u32 fcvtp(float a, float b) { return dint(ceil(a), 0); } static u32 fcvtn(float a, float b) { return dint(rint(a), 1); }
static u32 d2s(double a) { return dint(a, 1); } static u32 d2u(double a) { return dint(a, 0); }
static float rinta(float a) { return roundf(a); } static float rintm(float a) { return floorf(a); } static float rintp(float a) { return ceilf(a); } static float rintz(float a) { return truncf(a); } static float rintn(float a) { return rintf(a); }
static float vmla(float x, float a, float b) { volatile float p = a * b; return x + p; } static float vmls(float x, float a, float b) { volatile float p = a * b; return x - p; } static float vnmla(float x, float a, float b) { volatile float p = a * b; return -x - p; } static float vnmls(float x, float a, float b) { volatile float p = a * b; return p - x; }
static float vfma(float x, float a, float b) { return fmaf(a, b, x); } static float vfms(float x, float a, float b) { return fmaf(-a, b, x); } static float vfnma(float x, float a, float b) { return fmaf(-a, b, -x); } static float vfnms(float x, float a, float b) { return fmaf(a, b, -x); }
static double vmlad(double x, double a, double b) { volatile double p = a * b; return x + p; } static double vnmlsd(double x, double a, double b) { volatile double p = a * b; return p - x; } static double vfmad(double x, double a, double b) { return fma(a, b, x); } static double vfnmad(double x, double a, double b) { return fma(-a, b, -x); }
static float tofix(float a) { union { float f; u32 u; } v; v.u = dint((double)a * 4096, 1); return v.f; } static float fromfix(float a) { union { float f; u32 u; } v; v.f = a; return (float)(v.u & 0xffff) / 32; }
static u32 addf(u32 a, u32 b, u32 c, u32 *f) { u64 t = (u64)a + b + c; u32 r = (u32)t; *f = (r >> 31) << 3 | (r == 0) << 2 | (t >> 32 ? 2 : 0) | (((a ^ r) & (b ^ r)) >> 31); return r; }
static u32 flags(u32 a, u32 b) { u32 s, t, r = addf(a, b, 0, &s); r = addf(r, a, s >> 1 & 1, &t); r = addf(r, ~b, t >> 1 & 1, &t); return r ^ s ^ t << 8; }
static u32 fcmp(float a, float b) { return a != a || b != b ? 3 : a < b ? 8 : a == b ? 6 : 2; }
static u32 shc(u32 a, u32 n) { u32 r = 0; n &= 255; for (int k = 0; k < 4; k++) { u32 v, c = 0; if (!n) v = a; else if (k == 0) { v = n < 32 ? a << n : 0; c = n > 32 ? 0 : a >> (32 - n) & 1; } else if (k == 1) { v = n < 32 ? a >> n : 0; c = n > 32 ? 0 : a >> (n - 1) & 1; }
  else if (k == 2) { v = (i32)a >> (n < 32 ? n : 31); c = n < 32 ? a >> (n - 1) & 1 : a >> 31; } else { v = ror(a, n & 31); c = v >> 31; }
  u32 nz = (v >> 31) << 2 | (v == 0) << 1; r = r * 33 + v + (nz | c); } return r; }
#endif

static u32 seed; static u32 rnd(void) { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; return seed; }
// numbers of every size, and the ones where things go wrong
static u32 num(void) { u32 k = rnd(), v = rnd(); switch (k >> 28) { case 0: return 0; case 1: return 0xffffffffu; case 2: return 0x80000000u; case 3: return 0x7fffffffu; case 4: return v & 255; case 5: return v & 0xffff; case 6: return -(v & 255); case 7: return 1; case 8: return v & 0x7fff7fffu; case 9: return v | 0x80008000u; default: return v; } }
static float fnum(void) { union { u32 u; float f; } v; u32 k = rnd(); switch (k >> 28) { case 0: return 0; case 1: return -0.0f; case 2: return 1; case 3: v.u = 0x7f800000; return v.f; case 4: v.u = rnd(); return v.u % 255 == 255 ? 0 : v.f; case 5: return (float)(i32)rnd(); case 6: return (float)(i32)(rnd() & 255) + 0.5f; case 7: return -(float)(i32)(rnd() & 255) - 0.5f; default: return ((float)(i32)rnd()) / 65536.0f; } }
static double dnum(void) { u32 k = rnd(); switch (k >> 29) { case 0: return 0; case 1: return 1; case 2: return (double)(i32)rnd() * 4294967296.0 + rnd(); case 3: return fnum(); default: return ((double)(i32)rnd()) / 1048576.0 / (double)((rnd() & 1023) + 1); } }
static u32 fbits(float f) { union { float f; u32 u; } v; v.f = f; return f != f ? 0x7fc00000 : v.u; }
static u32 dbits(double d) { union { double d; u32 u[2]; } v; v.d = d; return d != d ? 0x7ff80000 : v.u[0] * 31 + v.u[1]; }
static u32 L(u64 v) { return (u32)v * 31 + (u32)(v >> 32); }

#define T1(n) static u32 t_##n(void) { return n(num()); }
#define T2(n) static u32 t_##n(void) { u32 a = num(), b = num(); return n(a, b); }
#define T3(n) static u32 t_##n(void) { u32 a = num(), b = num(), c = num(); return n(a, b, c); }
#define TL(n) static u32 t_##n(void) { u64 x = (u64)num() << 32 | num(); u32 a = num(), b = num(); return L(n(x, a, b)); }
#define TF(n) static u32 t_##n(void) { float a = fnum(), b = fnum(); return n(a, b); }
#define TF1(n) static u32 t_##n(void) { return fbits(n(fnum())); }
#define TF3(n) static u32 t_##n(void) { float a = fnum(), b = fnum(), c = fnum(); return fbits(n(a, b, c)); }
#define TD3(n) static u32 t_##n(void) { double a = dnum(), b = dnum(), c = dnum(); return dbits(n(a, b, c)); }
// name of each test, given to a macro
#define PS(X, n) X(s##n) X(u##n) X(q##n) X(sh##n) X(uq##n) X(uh##n)
#define ALL2(X) PS(X, add8) PS(X, add16) PS(X, asx) PS(X, sub8) PS(X, sub16) PS(X, sax) X(qadd) X(qsub) X(qdadd) X(qdsub) X(usad8) X(smulbb) X(smulbt) X(smultb) X(smultt) X(smulwb) X(smulwt) X(smuad) X(smuadx) X(smusd) X(smusdx) X(smmul) X(smmulr) X(sxtab16) X(uxtab) X(sxtah) X(pkhbt) X(pkhtb) X(flags) X(shc)
#define ALL3(X) X(usada8) X(smlabb) X(smlatt) X(smlabt) X(smlawb) X(smlad) X(smladx) X(smlsd) X(smlsdx) X(smmla) X(smmlar) X(smmls) X(smmlsr)
#define ALL1(X) X(rev16) X(revsh) X(rbit) X(ssat9) X(usat7) X(ssat16) X(usat16) X(sxtb16r) X(uxtb16) X(sxthr) X(uxthr) X(rrx)
#define ALLL(X) X(umaal) X(smlalbb) X(smlaltt) X(smlalbt) X(smlald) X(smlaldx) X(smlsld) X(smlsldx) X(umlal) X(smlal)
#define ALLF(X) X(f2s) X(f2u) X(f2sr) X(fcvta) X(fcvtm) X(fcvtp) X(fcvtn) X(fcmp)
#define ALLF1(X) X(rinta) X(rintm) X(rintp) X(rintz) X(rintn) X(tofix) X(fromfix)
#define ALLF3(X) X(vmla) X(vmls) X(vnmla) X(vnmls) X(vfma) X(vfms) X(vfnma) X(vfnms)
#define ALLD3(X) X(vmlad) X(vnmlsd) X(vfmad) X(vfnmad)
ALL2(T2) ALL3(T3) ALL1(T1) ALLL(TL) ALLF(TF) ALLF1(TF1) ALLF3(TF3) ALLD3(TD3)
static u32 t_d2s(void) { return d2s(dnum()); } static u32 t_d2u(void) { return d2u(dnum()); }

// ---- ordinary C, for what compilers make of it
static u32 t_arith(void) { u32 a = num(), b = num(), c = num(); return (a + b) ^ (b - c) * 7 ^ (a & ~b) ^ (a | ~c) ^ (a << 3) + (b >> 5) ^ (u32)((i32)c >> 9) ^ (a ^ b << 11) ^ (c - (a << 2)) ^ (0x1234 - a); }
static u32 t_divs(void) { i32 a = num(), b = num(); u32 c = num(), d = num(); if (!b || (a == INT32_MIN && b == -1)) b = 3; if (!d) d = 9; return a / b * 3 + a % b + c / d * 5 + c % d + a / 7 + c / 10 + a % 1000; }
static u32 t_wide(void) { u64 a = (u64)num() << 32 | num(), b = (u64)num() << 32 | num(); u32 s = rnd() & 63; i64 c = (i64)a; return L(a + b) ^ L(a - b) * 3 ^ L(a * b) ^ L(a << s) ^ L(a >> s) * 5 ^ L((u64)(c >> s)) ^ (a < b) ^ (c < (i64)b) << 1 ^ L(-a) ^ (a == b) << 3; }
static u32 t_wdiv(void) { u64 a = (u64)num() << 32 | num(), b = num() & 0xffffff; u64 r = 0, q = 0; if (!b) b = 77; for (int i = 63; i >= 0; i--) { r = r << 1 | (a >> i & 1); q <<= 1; if (r >= b) { r -= b; q |= 1; } } return L(q) ^ L(r); }
static u32 t_cond(void) { i32 a = num(), b = num(); u32 c = a, d = b, r = 0; if (a > b) r |= 1; if (a >= b) r |= 2; if (a < 0) r |= 4; if (c > d) r |= 8; if (c <= d) r |= 16; r += a > 100 ? b : c < 50 ? 3 : 9; r ^= a < b && c > d ? 0x1000 : 0x2000; if (!(a & 64) || (b & 32)) r *= 3; return r + (a == b) * 17 + (a != 5 ? 1 : 0) + (a - b < 0) * 4; }
static u32 t_bits(void) { struct { u32 a : 5, b : 11, c : 1; i32 d : 9, e : 6; } f; u32 v = num(), w = num(); f.a = v; f.b = v >> 3; f.c = w; f.d = w >> 7; f.e = v >> 13; f.b += f.a; return f.a + f.b * 32 + f.c * 7 + (u32)f.d * 1001 + (u32)f.e * 77 + (v ? __builtin_clz(v) : 40) + (w ? __builtin_ctz(w) : 50) + __builtin_popcount(v) + __builtin_bswap32(w); }
static u8 mem[4096] __attribute__((aligned(8)));
static u32 t_mem(void) { u32 r = 0, o = rnd() % 4000; u32 v = num(); __builtin_memcpy(mem + o, &v, 4); *(u16 *)(mem + (o & ~1)) += 77; *(i8 *)(mem + o + 3) -= 5; r += *(i16 *)(mem + (o & ~1)) + *(i8 *)(mem + o + 1); u32 w; __builtin_memcpy(&w, mem + o + 1, 4); r ^= w; u16 h; __builtin_memcpy(&h, mem + o + 3, 2); r += h; u32 *p = (u32 *)(mem + (o & ~7)); p[0] += 3; p[1] ^= p[0]; *p++ = v; *p-- += w; for (int i = 0; i < 9; i++) r = r * 31 + mem[(o + i * 5) & 4095]; u64 *q = (u64 *)(mem + (o & 4088)); q[0] += v; return r ^ (u32)(q[0] >> 32); }
static u32 t_switch(void) { u32 v = rnd() % 24, a = num(); switch (v) { case 0: return a + 1; case 1: return a * 3; case 2: return a ^ 0xff; case 3: return a >> 2; case 4: return ~a; case 5: return a - 9; case 6: return a << 7; case 7: return a / 3; case 9: return 1; case 10: return a & 77; case 11: return a | 1; case 13: return a + 1000000; case 17: return a * a; case 19: return a % 11; default: return v; } }
static u32 rec(u32 n, u32 a, u32 b, u32 c, u32 d, u32 e, u32 f) { return n ? rec(n - 1, b + n, c, d ^ a, e, f + a, a) + a * n : a + b + c + d + e + f; }
static u32 (*volatile table[4])(void) = { t_arith, t_cond, t_bits, t_wide };
static u32 t_calls(void) { u32 n = rnd() & 15; return rec(n, 1, 2, 3, 4, 5, n) + table[n & 3](); }
static u32 t_copy(void) { struct big { u32 v[17]; u8 c[5]; } a, b; for (int i = 0; i < 17; i++) a.v[i] = rnd(); for (int i = 0; i < 5; i++) a.c[i] = (u8)(i * 3); b = a; b.v[3] += 5; a = b; u32 r = 0; for (int i = 0; i < 17; i++) r = r * 33 + a.v[i]; return r + a.c[4]; }
static u32 t_float(void) { float a = fnum(), b = fnum(), c = fnum(); u32 r = fbits(a + b) ^ fbits(a * b) * 3 ^ fbits(a - c) * 5 ^ fbits(a / b) * 7; r ^= (a < b) | (a <= b) << 1 | (a > b) << 2 | (a >= b) << 3 | (a == b) << 4 | (a != b) << 5; r ^= fbits(-a) ^ fbits(__builtin_fabsf(b)); r += fbits(__builtin_sqrtf(__builtin_fabsf(c))); r ^= fbits(a > b ? a : c); return r + fbits((float)(i32)num()) + fbits((float)num()) + fbits(2.5f) + fbits(-0.125f * c); }
static u32 t_double(void) { double a = dnum(), b = dnum(), c = dnum(); u32 r = dbits(a + b) ^ dbits(a * b) * 3 ^ dbits(a - c) * 5 ^ dbits(a / b) * 7; r ^= (a < b) | (a <= b) << 1 | (a > b) << 2 | (a >= b) << 3 | (a == b) << 4; r ^= dbits(-a) ^ dbits(__builtin_fabs(b)); r += dbits(__builtin_sqrt(__builtin_fabs(c))); r ^= dbits(a > b ? a : c) ^ fbits((float)a) ^ dbits((double)fnum()); return r + dbits((double)(i32)num()) + dbits((double)num()) + dbits(3.5); }
static u32 t_farray(void) { static float m[40]; static double n[12]; for (int i = 0; i < 40; i++) m[i] = (float)(i32)(rnd() & 4095) / 16.0f; for (int i = 0; i < 12; i++) n[i] = m[i] * 2.0; float s = 0; double t = 0; for (int i = 0; i < 39; i++) { m[i] = m[i] * 0.5f + m[i + 1]; s += m[i]; } for (int i = 0; i < 12; i++) t += n[i] * n[11 - i]; return fbits(s) ^ dbits(t); }
static u32 t_sort(void) { u32 a[24]; for (int i = 0; i < 24; i++) a[i] = num(); for (int i = 1; i < 24; i++) { u32 v = a[i]; int j = i; while (j && a[j - 1] > v) { a[j] = a[j - 1]; j--; } a[j] = v; } u32 r = 0; for (int i = 0; i < 24; i++) r = r * 31 + a[i]; return r; }
static u32 t_crc(void) { u32 c = ~0u; for (int i = 0; i < 64; i++) { c ^= rnd() & 255; for (int b = 0; b < 8; b++) c = (c >> 1) ^ ((0u - (c & 1)) & 0xedb88320u); } return ~c; }
#define PLAIN(X) X(d2s) X(d2u) X(arith) X(divs) X(wide) X(wdiv) X(cond) X(bits) X(mem) X(switch) X(calls) X(copy) X(float) X(double) X(farray) X(sort) X(crc)

#define EVERY(X) ALL2(X) ALL3(X) ALL1(X) ALLL(X) ALLF(X) ALLF1(X) ALLF3(X) ALLD3(X) PLAIN(X)
#define ENTRY(n) { #n, t_##n },
static const struct { const char *name; u32 (*f)(void); } tests[] = { EVERY(ENTRY) };
#define COUNT (sizeof tests / sizeof *tests)
#ifdef __arm__
__attribute__((section(".entry"), used)) const char *entry(u32 k, u32 rounds, u32 *out) {
#else
#include <stdio.h>
static const char *entry(u32 k, u32 rounds, u32 *out) {
#endif
  if (k >= COUNT) return 0;
  seed = 0x9e3779b9u + k; u32 r = 0; for (u32 i = 0; i < rounds; i++) r = r * 31 + tests[k].f(); *out = r; return tests[k].name;
}
#ifndef __arm__
int main(void) { u32 v; const char *n; for (u32 k = 0; (n = entry(k, 3000, &v)); k++) printf("%s %u\n", n, v); return 0; }
#endif
