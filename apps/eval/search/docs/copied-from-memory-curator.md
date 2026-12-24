# Code copied from memory-curator

`buildIndex`, which `indexCollection` (words) and `indexVectors` (meaning) call, runs its elt pipeline inside a `SingleFlight` over a `SocketStore` of `@zukhruf/single-flight`, so callers that index one file at once share one load (#8142). memory-curator already does this for its index of memories. This project keeps its own copy of the wiring, and does not share it with memory-curator.

The reason is the Rule of Three. It counts places, not packages. This is the second place, so the wiring is copied, and it is extracted only when a third place needs it. Until then, mirror every fix in both copies and name both files in the commit.

The source is in the agent-plugin repository, `apps/personal/skills/memory-curator/memory/retrieval/memory-index.ts`, as of agent-plugin commit `a9c6f29`. The copy is `src/indexing/collection-index.ts` of this project.

## What was copied

| memory-curator (`MemoryIndex`)                                                      | This project (`buildIndex`)            |
| ----------------------------------------------------------------------------------- | -------------------------------------- |
| `refresh`: a `SocketStore` for each call, disposed when its flight ends             | the same                               |
| `refresh`: the folder `flights` beside the index file                               | `flights` in `output/cache/elt/`       |
| `refresh`: the path of the index file is the key                                    | the same                               |
| `#refresh`: `warehouse.apply` with `rows: 'keep'`, then the pipeline, in one flight | the same, in the function of the `run` |

## What changed, and why

- **The flight has no value.** memory-curator's flight gives how many passages it embedded, as JSON that zod parses, because its caller reports the number. No caller here reads a number of the load, so the flight is a `SocketStore<void>`: the codec writes an empty text and reads `undefined`.
- **The check that the index is whole reads the vectorizer's status row.** memory-curator reads elt's `readDerivedStatus`; this project moves onto elt's `pipeline.status()` when elt has it (elt #9731). Both check inside the flight, so a joiner gets the leader's error, and no caller reads the status while another caller's load runs.
