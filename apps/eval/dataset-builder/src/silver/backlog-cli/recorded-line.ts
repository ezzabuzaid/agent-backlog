import { type ShellLine, ShellParser, ShellSyntaxError } from '@zukhruf/shell';

// Loading compiles the parser's wasm, so it runs once per process.
const shell = await ShellParser.load();

/** A command line that a transcript recorded, on a machine this one knows nothing of. */
export class RecordedLine {
  readonly #text: string;

  constructor(text: string) {
    this.#text = text;
  }

  /**
   * The arguments of each run of `program`, in the order the shell runs them.
   * An argument is empty when it holds an expansion that the line does not set.
   */
  async *runs(program: string): AsyncGenerator<readonly string[]> {
    try {
      for await (const item of this.#parse().walk({
        cwd: null,
        // `unset`, since under `unknown` any program may be an exported
        // function that sets the line's own variables.
        environment: { variables: new Map(), rest: 'unset' },
      }))
        if (item.kind === 'program' && item.name === program)
          yield item.args.map((word) =>
            word.kind === 'known' ? word.value : '',
          );
    } catch (error) {
      // No shell parses the line, or a script inside it (`bash -c '…'`), and
      // then the runs before that script count.
      if (!(error instanceof ShellSyntaxError)) throw error;
    }
  }

  /** Bash first, then zsh, the Mac's login shell. */
  #parse(): ShellLine {
    try {
      return shell.parse(this.#text, 'bash');
    } catch (error) {
      if (!(error instanceof ShellSyntaxError)) throw error;
      return shell.parse(this.#text, 'zsh');
    }
  }
}
