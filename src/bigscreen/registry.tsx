// Compatibility barrel for the former Big Screen registry grab-bag.
//
// The implementation now lives in focused modules:
//   • `sections.ts`              icons, section model, path matching
//   • `routes.ts`                the desktop/bigscreen ShellSwitch
//   • `../routes/routePairs.tsx` the route pair table
//
// App.tsx (owned by another lane) still imports the route table and the
// switch from here; during integration its import can point directly at
// `./routes/routePairs` and `./bigscreen/routes`. All other consumers
// already import from the focused modules.

export * from "./sections";
export * from "./routes";
export * from "../routes/routePairs";
