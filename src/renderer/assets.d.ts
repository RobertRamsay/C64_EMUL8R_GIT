/** package.json version, set by build.mjs */
declare const __APP_VERSION__: string;

declare module '*.prg' {
  const data: Uint8Array;
  export default data;
}

declare module '*.ub' {
  const text: string;
  export default text;
}

declare module '*.ubp' {
  const text: string;
  export default text;
}

declare module '*.bin' {
  const data: Uint8Array;
  export default data;
}

declare module '*.asm' {
  const data: Uint8Array;
  export default data;
}

declare module '*.wav' {
  const data: Uint8Array;
  export default data;
}
