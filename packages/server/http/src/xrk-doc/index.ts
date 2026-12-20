export {
  dataPath,
  readJsonFile,
  writeJsonFile,
  ensureDir,
} from "./json-store.js";
export {
  readRevisionedDoc,
  writeRevisionedDoc,
  patchRevisionedDoc,
  type XrkRevisionedDoc,
} from "./xrk-json-store.js";
export {
  createXrkDocStore,
  type XrkDocStore,
} from "./doc-store.js";
