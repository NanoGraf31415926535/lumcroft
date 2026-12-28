declare module "*.wasm?url" {
  const url: string;
  export default url;
}

declare module "*?raw" {
  const text: string;
  export default text;
}

declare module "*.css" {
  const url: string;
  export default url;
}