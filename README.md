# F12O (Factory Studio)

A canvas for designing assembly lines and running a software factory on
them. Drag machines onto the canvas, wire them up, give the planner a seed
describing what to build, press Run, and watch the machines plan, build,
validate and commit the work into a folder of your choice.

F12O is self-contained. It ships the factory (a small Go program) as a
binary in `bin/`, runs [pi](https://github.com/badlogic/pi-mono) as the
coding agent from its own `node_modules`, and starts and stops the factory
daemon itself.

<img width="1450" height="838" alt="image" src="https://github.com/user-attachments/assets/f12dc6e7-6ee7-40b7-a3f2-6848c9952c7a" />


## How it works

A **factory** is a loop: it hands the state of the work to one machine,
reads which way the machine's answer points, and hands the work to the next
machine, until the planner says the plan is complete.

An **assembly line** is the route between the machines, drawn on the
canvas. There are three kinds of machine:

- **planner**: reads the seed, writes the plan as a list of tasks, and
  declares the plan complete when every task is done. One per line.
- **doer**: does the next task in the plan and stages the work.
- **validator**: looks at the doer's staged work through one lens
  (single-responsibility, testability, security, usability, …) and says
  whether it is satisfied, with findings the doer can act on.

Each line (connection) carries a label that names a field of the previous
machine's answer: `satisfied`, `not satisfied`, `complete`, `not complete`.
An unlabelled connection is always taken. Several unlabelled connections out
of one machine fan out: those machines run at once, and their branches must
meet again at one machine, which gets all their reports.

Every machine is a folder with its instructions (`AGENTS.md`), its model
(`machine.json`) and its login. Save writes the line into the target folder:

    <target>/.assembly-lines/main/assembly-line.dot
    <target>/.assembly-lines/main/machines/<machine>/AGENTS.md
    <target>/.assembly-lines/main/machines/<machine>/machine.json
    <target>/.assembly-lines/main/runs/<run>/plan.md
    <target>/.assembly-lines/main/runs/<run>/record.jsonl

The factory commits the work into the target folder as it goes, one commit
per task, so a run can be stopped and carried on later.

<img width="681" height="532" alt="image" src="https://github.com/user-attachments/assets/aa4f84aa-46eb-4578-8cfd-9f8a88cba3df" />


## Install

You need:

- **Node 22.15 or newer**: https://nodejs.org
- **Go 1.22 or newer**, to build the factory binary once: https://go.dev/dl/
- **Git**, which the factory uses to commit the work.
- **A model provider login**, one of:
  - a pi login: run `npx pi` once, then type `/login` and sign in to
    Anthropic or OpenAI. The login is kept in `~/.pi/agent/auth.json` and
    every machine links to it.
  - an API key, entered on each machine's edit panel in the page, or set in
    the environment as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.

Then:

    git clone <this repository> F12O
    cd F12O
    npm install
    npm start

The first `npm start` builds the factory binary for your machine into
`bin/factory-<os>-<arch>` (about ten seconds), then opens the server at
http://localhost:3000. Set `PORT` to use another port.

To build the binary by hand, or for another machine:

    npm run build-factory                 # this machine
    npm run build-factory -- linux/amd64  # another

## Use it

1. **Pick a target folder.** Type an absolute path into the box at the top
   left. It is where the work goes, and where the line is saved. It must be
   under your home folder; it is created if it does not exist. To build on
   an existing GitHub repository, paste its URL in the second row and press
   *Clone into folder*.

2. **Start from a template**, in the palette on the left:
   - **Standard loop**: planner → doer → validator. The validator sends the
     doer back when not satisfied, and the planner on when satisfied.
   - **Fan out**: the doer's work goes to three validators at once
     (single-responsibility, testability, security), which meet at a decider
     that weighs their findings.

   Both templates seed the planner with a terminal tic-tac-toe game, as a
   first thing to try. Or drag machines from the palette and connect them
   yourself: drag from a machine's right port to another's left port, and
   click a connection to label it.

3. **Edit a machine.** Click a machine twice to open its panel: its name,
   the seed (planner only), the instructions (validators), and the provider,
   model and login it uses. The seed is what you want built; write it the
   way you would brief a contractor.

4. **Save**, then **Check**. Save writes the line into the target. Check
   asks the factory whether it accepts the line: every machine must have a
   login, every machine must be able to reach the finish, and fanned-out
   branches must meet.

5. **Run.** Give the run a name and press *Run*. The logs panel at the
   bottom shows each machine's output as it streams, the tokens it spends,
   and a banner when the run ends. Drag the panel's top edge to resize it,
   or press ⤢ to fill the window. The pill in the header says what the
   factory is doing; *Restart factory* stops the daemon so the next run
   starts a fresh one.

   Press *Run* again with the same name to carry on a run that was stopped
   or failed: the tasks already done are kept.

6. **Push.** *Push to repo* sends the commits the factory made to the GitHub
   repository you cloned from. *Auto-push* does it when a run finishes.

When the run finishes, the result is in the target folder. For the
tic-tac-toe seed: `cd <target> && npm start`.

## Tips

- A machine's instructions are its whole personality. If a validator is too
  strict or a doer wanders, edit the instructions, Save, and run again.
- Keep the planner's seed concrete: what it runs on, how to start it, what
  it must not do (for example, never start an interactive program during a
  run, since no one is there to press keys).
- A run stops when a machine has had its attempts at one task without the
  line moving on. The banner and the logs say which machine and why.
- The factory daemon keeps running between runs. `Restart factory` in the
  header, or `bin/factory-<os>-<arch> stop` in a terminal, stops it.

## Develop

    npm test               # the studio's suite (node --test)
    go build -C factory .  # the factory alone

The factory is `factory/main.go`. The server is Express (`server/`), the
page is plain HTML, SVG and JavaScript (`public/`), and `bin/pi-rpc-acp`
bridges pi to the Agent Client Protocol the factory speaks to its machines.
