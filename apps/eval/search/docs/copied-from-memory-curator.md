# Code copied from memory-curator

`CollectionIndexes`, whose methods `words` and `vectors` the functions `indexCollection` and `indexVectors` call, runs its elt pipeline inside a `SingleFlight` over a `SocketStore` of `@zukhruf/single-flight`, so callers that index one file at once share one load (#8142). memory-curator already does this for its index of memories. This project keeps its own copy of the wiring, and does not share it with memory-curator.

The reason is the Rule of Three. It counts places, not packages. This is the second place, so the wiring is copied, and it is extracted only when a third place needs it. Until then, mirror every fix in both copies and name both files in the commit.

The source is in the agent-plugin repository, `packages/memory-recall/src/memory-index.ts`. The copy was made as of agent-plugin commit `a9c6f29`, when the file was `apps/personal/skills/memory-curator/memory/retrieval/memory-index.ts`. The copy is `src/indexing/collection-index.ts` of this project.

## What was copied

| memory-curator (`MemoryIndex`)                                                      | This project (`CollectionIndexes`)                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refresh`: a `SocketStore` for each call, disposed when its flight ends             | the same                                                                                                                                                                                                                   |
| `refresh`: the folder `flights` beside the index file                               | `flights` in `output/cache/elt/`                                                                                                                                                                                           |
| `refresh`: the path of the index file is the key                                    | the same                                                                                                                                                                                                                   |
| `#refresh`: `warehouse.apply` with `rows: 'keep'`, then the pipeline, in one flight | the same, in the function of the `run`; before the apply, this copy and the CLI's drop the table `_elt_copies` that elt 0.24.103 removed (#11723). The source does not: its index never had the table (read on 2026-12-28) |

## What changed, and why

- **The flight gives the status of the index, and a caller that joined can ask again.** memory-curator's flight gives how many passages it embedded, because its caller reports the number. Here it gives the state and the counts of the vectorizer's status row, also as JSON that zod parses, because this project has two kinds of load of one file: a load by words is whole with no vector. A caller by meaning that joined one sees in the status that vectors are missing, and runs the flight again. The key stays the file for both kinds: elt lets the newest load of a file close the earlier one, so two flights at once would break each other. memory-curator has one kind of load, whose check always covers the vectors, so a joiner there always gets a whole index and that copy needs no such repeat.
- **The check that the index is whole reads the vectorizer's status row.** memory-curator reads elt's `readDerivedStatus`; this project moves onto elt's `pipeline.status()` when elt has it (elt #9731). Both check inside the flight, so a joiner gets the leader's error or, here, its status, and no caller reads the status while another caller's load runs.
