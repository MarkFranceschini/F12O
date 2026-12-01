// The factory: a daemon that interprets assembly lines. Lines live in the
// target, in .assembly-lines/<line>/: a graph, assembly-line.dot, whose
// nodes are machines, each a folder in machines/ beside it, the
// configuration of the ACP agent that runs it, with its AGENTS.md, its
// machine.json and its login. A run is a named execution of one line on a
// seed: it lives in the line's runs/<run>/, with its settings, its plan and
// its record, and the factory commits that folder in commits of its own.
//
// Starting a run hands it to the factory, which keeps working after the
// command returns; watching attaches to the run's record and follows it;
// stopping interrupts the machines at once. The factory speaks the Agent
// Client Protocol to each machine over its stdin and stdout: what the
// machine generates goes into the record a line at a time, and so does
// what it spends.
//
// The factory reads the line before any work, refuses one it cannot run,
// and then walks it: run the node's machine, read its result, take the
// edge whose label matches a field of the result, until the line reaches
// finish. It writes none of the machines' work and never reads the plan.
package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

// result is what a machine answers with: the last line of its answer that
// is JSON. The line routes on its boolean fields.
type result map[string]any

// machine is a node of the line, read from its folder.
type machine struct {
	name    string
	dir     string
	harness string // the ACP agent: pi's bridge, unless machine.json names another
	model   string // passed to the agent when machine.json names one
}

// edge routes from one node to another. A label names a field of the
// result of the machine it leaves: the edge is taken when that field is
// true, or, with "not " in front, when it is false. No label: always.
type edge struct {
	from, to, label string
}

// line is the assembly line: its folder, its edges in file order, its
// machines, and the closer: the machine with an edge to finish, which
// decides when the line ends. The target is committed each time the
// line comes back to it.
type line struct {
	dir      string
	edges    []edge
	machines map[string]machine
	closer   string
}

// settings is what a run remembers from its first invocation, in run.json
// in its folder.
type settings struct {
	Line string `json:"line"`
	Seed string `json:"seed"`
}

// job is everything an invocation needs to know.
type job struct {
	name, target, seed, plan, run string
	attempts                      int
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "daemon":
			daemon()
			return
		case "watch":
			watch(os.Args[2:])
			return
		case "stop":
			stopCommand(os.Args[2:])
			return
		case "status":
			statusCommand(os.Args[2:])
			return
		case "say":
			sayCommand(os.Args[2:])
			return
		}
	}
	start(os.Args[1:])
}

// start validates a run and hands it to the factory.
func start(args []string) {
	flags := flag.NewFlagSet("factory", flag.ExitOnError)
	name := flags.String("run", "", "the run's name")
	target := flags.String("target", "", "the folder to build in, which holds the run")
	lineName := flags.String("line", "", "the target's assembly line the run executes, given when the run starts")
	seed := flags.String("seed", "", "the seed file that says what to build, given when the run starts")
	attempts := flags.Int("attempts", 3, "how many times a machine may run on one task before the factory gives up")
	check := flags.Bool("check", false, "read the target's assembly line, say whether the factory accepts it, and stop")
	wait := flags.Bool("wait", false, "wait for the run to end before returning")
	flags.Parse(args)

	if *target == "" {
		die("a target is required")
	}
	targetPath, _ := filepath.Abs(*target)
	lines := filepath.Join(targetPath, ".assembly-lines")

	if *check {
		l, err := loadLine(lines, *lineName)
		if err != nil {
			die("the factory refuses the assembly line:\n" + err.Error())
		}
		fmt.Printf("the factory accepts the assembly line in %s, with machines %s\n", l.dir, strings.Join(l.names(), ", "))
		return
	}
	if *name == "" {
		die("a run is required")
	}

	// A run remembers its line and its seed. Naming them again is fine
	// when they are the same; naming others is refused.
	var s settings
	runDir := findRun(lines, *name, &s)
	if runDir != "" {
		if *lineName != "" && *lineName != s.Line {
			die(fmt.Sprintf("the %q run already has a line: %s", *name, s.Line))
		}
		if *seed != "" && absolute(*seed) != s.Seed {
			die(fmt.Sprintf("the %q run already has a seed: %s", *name, s.Seed))
		}
	} else {
		if *lineName == "" {
			die(fmt.Sprintf("the %q run has not started: say which line it runs, and its seed", *name))
		}
		s = settings{Line: *lineName, Seed: absolute(*seed)}
		runDir = filepath.Join(lines, s.Line, "runs", *name)
	}
	if _, err := os.Stat(s.Seed); s.Seed == "" || err != nil {
		die("there is no seed")
	}

	l, err := loadLine(lines, s.Line)
	if err != nil {
		die("the factory refuses the assembly line:\n" + err.Error())
	}
	for _, name := range l.names() {
		if err := l.machines[name].signedIn(); err != nil {
			die(err.Error())
		}
	}

	if err := prepare(targetPath); err != nil {
		die(err.Error())
	}
	os.MkdirAll(runDir, 0o755)
	if text, err := json.Marshal(s); err == nil {
		os.WriteFile(filepath.Join(runDir, "run.json"), append(text, '\n'), 0o644)
	}

	reply, err := ask(request{Cmd: "start", Run: *name, Target: targetPath, Line: s.Line, Seed: s.Seed, RunDir: runDir, Attempts: *attempts}, true)
	if err != nil {
		die(err.Error())
	}
	if !reply.OK {
		die(reply.Message)
	}
	fmt.Println(reply.Message)
	if *wait {
		waitFor(*name, runDir)
	}
}

// findRun looks for a run's folder on any of the target's lines, and
// reads its settings.
func findRun(lines, name string, s *settings) string {
	for _, entry := range glob(filepath.Join(lines, "*", "runs", name, "run.json")) {
		text, _ := os.ReadFile(entry)
		json.Unmarshal(text, s)
		return filepath.Dir(entry)
	}
	return ""
}

// waitFor waits until the run is no longer running, then reports how it
// ended, the way the run's record says.
func waitFor(name, runDir string) {
	for {
		reply, err := ask(request{Cmd: "status"}, false)
		if err != nil || reply.Run != name {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	entries, _ := readRecord(filepath.Join(runDir, "record.jsonl"))
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		if e["kind"] != "run" {
			continue
		}
		switch e["state"] {
		case "failed":
			die(fmt.Sprint(e["error"]))
		case "stopped":
			fmt.Printf("run %s stopped\n", name)
		case "finished":
			fmt.Println("factory stopped")
		}
		return
	}
}

func absolute(path string) string {
	if path == "" {
		return ""
	}
	abs, _ := filepath.Abs(path)
	return abs
}

func glob(pattern string) []string {
	matches, _ := filepath.Glob(pattern)
	return matches
}

// ---- the daemon and its clients ----

// request is what a command asks the factory, over its socket; reply is
// the answer.
type request struct {
	Cmd      string `json:"cmd"` // start, stop, status, say
	Run      string `json:"run,omitempty"`
	Machine  string `json:"machine,omitempty"` // say: the machine the message is for
	Message  string `json:"message,omitempty"` // say: the message
	Target   string `json:"target,omitempty"`
	Line     string `json:"line,omitempty"`
	Seed     string `json:"seed,omitempty"`
	RunDir   string `json:"runDir,omitempty"`
	Attempts int    `json:"attempts,omitempty"`
}

type reply struct {
	OK       bool     `json:"ok"`
	Message  string   `json:"message,omitempty"`
	Run      string   `json:"run,omitempty"`      // status: the run that is running, if any
	Machines []string `json:"machines,omitempty"` // status: the machines at work
}

// socketPath is where this factory listens: one socket per factory
// executable, short enough for any system.
func socketPath() string {
	exe, _ := os.Executable()
	exe, _ = filepath.EvalSymlinks(exe)
	return fmt.Sprintf("/tmp/factory-%x.sock", sha256.Sum256([]byte(exe)))[:40]
}

// ask sends one request to the factory and reads its reply, starting the
// factory first if asked to and it is not running.
func ask(req request, startIfNeeded bool) (reply, error) {
	conn, err := net.Dial("unix", socketPath())
	if err != nil && startIfNeeded {
		if err := spawnDaemon(); err != nil {
			return reply{}, err
		}
		for i := 0; i < 50 && err != nil; i++ {
			time.Sleep(100 * time.Millisecond)
			conn, err = net.Dial("unix", socketPath())
		}
	}
	if err != nil {
		return reply{}, fmt.Errorf("the factory is not running")
	}
	defer conn.Close()
	text, _ := json.Marshal(req)
	if _, err := conn.Write(append(text, '\n')); err != nil {
		return reply{}, err
	}
	var r reply
	if err := json.NewDecoder(conn).Decode(&r); err != nil {
		return reply{}, fmt.Errorf("the factory did not answer: %w", err)
	}
	return r, nil
}

// spawnDaemon starts the factory in the background, detached from this
// terminal, logging beside the executable.
func spawnDaemon() error {
	exe, _ := os.Executable()
	exe, _ = filepath.EvalSymlinks(exe)
	log, err := os.OpenFile(filepath.Join(filepath.Dir(exe), "daemon.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	cmd := exec.Command(exe, "daemon")
	cmd.Stdout, cmd.Stderr = log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd.Start()
}

// running is the run the factory is working on, and the machines at work
// on it, each with the agent it is talking to.
type running struct {
	name   string
	rec    *recorder
	cancel context.CancelFunc
	done   chan struct{}
	mu     sync.Mutex
	agents map[string]*agent
}

// at records that a machine is working through an agent, or no longer.
func (r *running) at(machine string, a *agent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if a == nil {
		delete(r.agents, machine)
	} else {
		r.agents[machine] = a
	}
}

// working lists the machines at work, and the agent of one of them.
func (r *running) working(machine string) ([]string, *agent) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var names []string
	for name := range r.agents {
		names = append(names, name)
	}
	sort.Strings(names)
	return names, r.agents[machine]
}

// daemon is the factory itself: it takes one run at a time, works on it
// in the background, and answers status, stop and start requests.
func daemon() {
	os.Remove(socketPath())
	listener, err := net.Listen("unix", socketPath())
	if err != nil {
		die(err.Error())
	}
	defer os.Remove(socketPath())
	var mu sync.Mutex
	var active *running

	stopRun := func() {
		mu.Lock()
		r := active
		mu.Unlock()
		if r == nil {
			return
		}
		r.cancel()
		<-r.done
	}

	for {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		var req request
		if err := json.NewDecoder(bufio.NewReader(conn)).Decode(&req); err != nil {
			conn.Close()
			continue
		}
		answer := func(r reply) {
			text, _ := json.Marshal(r)
			conn.Write(append(text, '\n'))
			conn.Close()
		}
		switch req.Cmd {
		case "status":
			mu.Lock()
			r := reply{OK: true}
			if active != nil {
				r.Run = active.name
				r.Machines = active.rec.atWork()
			}
			mu.Unlock()
			answer(r)
		case "stop":
			mu.Lock()
			r := active
			mu.Unlock()
			if req.Run != "" && (r == nil || r.name != req.Run) {
				answer(reply{OK: false, Message: fmt.Sprintf("run %s is not running", req.Run)})
				continue
			}
			stopRun()
			if req.Run != "" {
				answer(reply{OK: true, Message: "stopped run " + req.Run})
				continue
			}
			// The socket goes before the answer, so a command sent right
			// after the stop finds no factory and starts a fresh one.
			listener.Close()
			os.Remove(socketPath())
			answer(reply{OK: true, Message: "factory stopped"})
			return
		case "say":
			mu.Lock()
			r := active
			mu.Unlock()
			if r == nil || r.name != req.Run {
				answer(reply{OK: false, Message: "refused: nothing is running"})
				continue
			}
			names, a := r.working(req.Machine)
			if a == nil {
				answer(reply{OK: false, Message: fmt.Sprintf("refused: %s is what is running", strings.Join(names, ", "))})
				continue
			}
			if err := a.steer(req.Message); err != nil {
				answer(reply{OK: false, Message: fmt.Sprintf("refused: %s did not take the message: %v", req.Machine, err)})
				continue
			}
			r.rec.message(req.Machine, req.Message)
			answer(reply{OK: true, Message: "delivered to " + req.Machine})
		case "start":
			mu.Lock()
			if active != nil {
				name := active.name
				mu.Unlock()
				answer(reply{OK: false, Message: "refused: run " + name + " is running"})
				continue
			}
			l, err := loadLine(filepath.Join(req.Target, ".assembly-lines"), req.Line)
			if err != nil {
				mu.Unlock()
				answer(reply{OK: false, Message: "the factory refuses the assembly line:\n" + err.Error()})
				continue
			}
			j := job{name: req.Run, target: req.Target, seed: req.Seed, run: req.RunDir, attempts: req.Attempts}
			j.plan = filepath.Join(req.RunDir, "plan.md")
			ctx, cancel := context.WithCancel(context.Background())
			r := &running{name: req.Run, rec: newRecorder(filepath.Join(req.RunDir, "record.jsonl")), cancel: cancel, done: make(chan struct{}), agents: map[string]*agent{}}
			active = r
			mu.Unlock()
			go func() {
				execute(ctx, l, j, r)
				mu.Lock()
				active = nil
				mu.Unlock()
				close(r.done)
			}()
			answer(reply{OK: true, Message: "started run " + req.Run})
		default:
			answer(reply{OK: false, Message: "unknown command " + req.Cmd})
		}
	}
}

// execute runs a run to its end, however it ends, records it, and leaves
// the run's folder committed.
func execute(ctx context.Context, l line, j job, r *running) {
	rec := r.rec
	rec.run(j.name, "started", "")
	err := work(ctx, l, j, r)
	switch {
	case ctx.Err() != nil:
		rec.run(j.name, "stopped", "")
	case err != nil:
		rec.run(j.name, "failed", err.Error())
	default:
		rec.run(j.name, "finished", "")
	}
	commitRun(j, "Record the "+j.name+" run")
}

func stopCommand(args []string) {
	flags := flag.NewFlagSet("stop", flag.ExitOnError)
	flags.String("target", "", "the run's target")
	name := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		name, args = args[0], args[1:]
	}
	flags.Parse(args)
	r, err := ask(request{Cmd: "stop", Run: name}, false)
	if err != nil {
		die(err.Error())
	}
	if !r.OK {
		die(r.Message)
	}
	fmt.Println(r.Message)
}

// sayCommand sends a message to a machine that is working now.
func sayCommand(args []string) {
	flags := flag.NewFlagSet("say", flag.ExitOnError)
	flags.String("target", "", "the run's target")
	name := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		name, args = args[0], args[1:]
	}
	flags.Parse(args)
	rest := flags.Args()
	if name == "" || len(rest) < 2 {
		die("say which run, which machine, and what: say <run> --target <target> <machine> <message>")
	}
	r, err := ask(request{Cmd: "say", Run: name, Machine: rest[0], Message: strings.Join(rest[1:], " ")}, false)
	if err != nil {
		die("refused: " + err.Error())
	}
	if !r.OK {
		die(r.Message)
	}
	fmt.Println(r.Message)
}

func statusCommand(args []string) {
	r, err := ask(request{Cmd: "status"}, false)
	if err != nil {
		die(err.Error())
	}
	if r.Run == "" {
		fmt.Println("the factory is running; no run is running")
		return
	}
	fmt.Printf("run %s is running; at work: %s\n", r.Run, strings.Join(r.Machines, ", "))
}

// ---- the record ----

// recorder keeps the run's record: one JSON line per event, in the run's
// folder. It also knows which machines are at work.
type recorder struct {
	path string
	mu   sync.Mutex
	work map[string]bool
}

func newRecorder(path string) *recorder {
	return &recorder{path: path, work: map[string]bool{}}
}

func (r *recorder) write(entry map[string]any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	entry["at"] = time.Now().Format(time.RFC3339Nano)
	text, _ := json.Marshal(entry)
	f, err := os.OpenFile(r.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	f.Write(append(text, '\n'))
	f.Close()
}

func (r *recorder) line(machine, text string) {
	r.write(map[string]any{"kind": "line", "machine": machine, "text": text})
}

func (r *recorder) usage(machine, provider string, in, out int) {
	r.write(map[string]any{"kind": "usage", "machine": machine, "provider": provider, "in": in, "out": out})
}

func (r *recorder) message(machine, text string) {
	r.write(map[string]any{"kind": "message", "machine": machine, "text": text})
}

func (r *recorder) machine(name, state string) {
	r.mu.Lock()
	if state == "started" {
		r.work[name] = true
	} else {
		delete(r.work, name)
	}
	r.mu.Unlock()
	r.write(map[string]any{"kind": "machine", "name": name, "state": state})
}

func (r *recorder) run(name, state, errText string) {
	entry := map[string]any{"kind": "run", "name": name, "state": state}
	if errText != "" {
		entry["error"] = errText
	}
	r.write(entry)
}

func (r *recorder) atWork() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var names []string
	for name := range r.work {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// readRecord reads a record's entries.
func readRecord(path string) ([]map[string]any, error) {
	text, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var entries []map[string]any
	for _, row := range strings.Split(string(text), "\n") {
		var e map[string]any
		if json.Unmarshal([]byte(row), &e) == nil && e != nil {
			entries = append(entries, e)
		}
	}
	return entries, nil
}

// watch prints a run's record from the start and follows it while the
// run is running: what each machine generates, what runs now, and what
// is spent, by machine, by provider and in all.
func watch(args []string) {
	flags := flag.NewFlagSet("watch", flag.ExitOnError)
	target := flags.String("target", "", "the run's target")
	name := ""
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		name, args = args[0], args[1:]
	}
	flags.Parse(args)
	if name == "" || *target == "" {
		die("say which run to watch, and its target")
	}
	targetPath, _ := filepath.Abs(*target)
	var s settings
	runDir := findRun(filepath.Join(targetPath, ".assembly-lines"), name, &s)
	if runDir == "" {
		die(fmt.Sprintf("there is no run called %q in %s", name, *target))
	}
	path := filepath.Join(runDir, "record.jsonl")

	byMachine := map[string][2]int{}
	byProvider := map[string]int{}
	total := 0
	working := map[string]bool{}
	seen := 0
	caughtUp := false
	for {
		entries, _ := readRecord(path)
		for _, e := range entries[seen:] {
			seen++
			switch e["kind"] {
			case "line":
				fmt.Printf("%-10s | %s\n", e["machine"], e["text"])
			case "message":
				fmt.Printf("%-10s | %s\n", "to "+fmt.Sprint(e["machine"]), e["text"])
			case "usage":
				m := fmt.Sprint(e["machine"])
				in, out := int(num(e["in"])), int(num(e["out"]))
				t := byMachine[m]
				byMachine[m] = [2]int{t[0] + in, t[1] + out}
				byProvider[fmt.Sprint(e["provider"])] += in + out
				total += in + out
				var providers []string
				for p := range byProvider {
					providers = append(providers, p)
				}
				sort.Strings(providers)
				parts := []string{fmt.Sprintf("%s %d in / %d out", m, byMachine[m][0], byMachine[m][1])}
				for _, p := range providers {
					parts = append(parts, fmt.Sprintf("%s %d", p, byProvider[p]))
				}
				parts = append(parts, fmt.Sprintf("run %d", total))
				fmt.Printf("%-10s %s\n", "tokens", strings.Join(parts, "   "))
			case "machine":
				m := fmt.Sprint(e["name"])
				if e["state"] == "started" {
					working[m] = true
					var names []string
					for n := range working {
						names = append(names, n)
					}
					sort.Strings(names)
					fmt.Printf("%-10s %s\n", "running", strings.Join(names, ", "))
				} else {
					delete(working, m)
				}
			case "run":
				state := fmt.Sprint(e["state"])
				switch state {
				case "failed":
					fmt.Printf("run %s failed: %s\n", e["name"], e["error"])
				default:
					fmt.Printf("run %s %s\n", e["name"], state)
				}
				if state != "started" && (caughtUp || seen == len(entries)) {
					return
				}
			}
		}
		caughtUp = true
		time.Sleep(100 * time.Millisecond)
	}
}

func num(v any) float64 {
	f, _ := v.(float64)
	return f
}

// ---- the assembly line ----

// A node is a word, or any name in double quotes, as Graphviz allows:
// "single-responsibility" is a fine machine.
var edgePattern = regexp.MustCompile(`^\s*(\w+|"[^"]+")\s*->\s*(\w+|"[^"]+")\s*(?:\[\s*label\s*=\s*"([^"]*)"\s*\])?\s*;?\s*$`)

// loadLine reads one of the target's assembly lines, the named one or its
// only one, and checks it can be run: every node is a machine the line
// has, finish can be reached from every machine, and branches meet.
func loadLine(lines, name string) (line, error) {
	if name == "" {
		entries, err := os.ReadDir(lines)
		if err != nil || len(entries) == 0 {
			return line{}, fmt.Errorf("there is no assembly line in %s", lines)
		}
		name = entries[0].Name()
	}
	l := line{dir: filepath.Join(lines, name), machines: map[string]machine{}}
	text, err := os.ReadFile(filepath.Join(l.dir, "assembly-line.dot"))
	if err != nil {
		return l, fmt.Errorf("there is no assembly-line.dot in %s", l.dir)
	}
	for _, row := range strings.Split(string(text), "\n") {
		if m := edgePattern.FindStringSubmatch(row); m != nil {
			l.edges = append(l.edges, edge{from: strings.Trim(m[1], `"`), to: strings.Trim(m[2], `"`), label: m[3]})
		}
	}
	if len(l.edges) == 0 {
		return l, fmt.Errorf("the assembly line has no edges")
	}

	var problems []string
	for _, name := range l.names() {
		dir := filepath.Join(l.dir, "machines", name)
		if !exists(dir) {
			problems = append(problems, fmt.Sprintf("it has no machine called %q", name))
			continue
		}
		l.machines[name] = loadMachine(name, dir)
	}
	for _, name := range l.names() {
		if !l.reaches(name, "finish", map[string]bool{}) {
			problems = append(problems, fmt.Sprintf("finish cannot be reached from %s", name))
		}
	}
	for _, name := range l.names() {
		if l.fansOut(name) {
			if _, err := l.meet(name); err != nil {
				problems = append(problems, err.Error())
			}
		}
	}
	for _, e := range l.edges {
		if e.to == "finish" && l.closer == "" {
			l.closer = e.from
		}
	}
	if l.closer == "" {
		problems = append(problems, "no machine has an edge to finish")
	}
	if len(problems) > 0 {
		return l, fmt.Errorf("%s", strings.Join(problems, "\n"))
	}
	return l, nil
}

// names lists the line's machines, in the order the line mentions them.
func (l line) names() []string {
	var names []string
	seen := map[string]bool{"start": true, "finish": true}
	for _, e := range l.edges {
		for _, n := range []string{e.from, e.to} {
			if !seen[n] {
				seen[n] = true
				names = append(names, n)
			}
		}
	}
	return names
}

func (l line) reaches(from, to string, seen map[string]bool) bool {
	if from == to {
		return true
	}
	seen[from] = true
	for _, e := range l.edges {
		if e.from == from && !seen[e.to] && l.reaches(e.to, to, seen) {
			return true
		}
	}
	return false
}

// out lists the edges leaving a node, in file order.
func (l line) out(node string) []edge {
	var edges []edge
	for _, e := range l.edges {
		if e.from == node {
			edges = append(edges, e)
		}
	}
	return edges
}

// fansOut says whether a node's edges out are several, and unlabelled:
// every machine they lead to runs, at the same time.
func (l line) fansOut(node string) bool {
	edges := l.out(node)
	if len(edges) < 2 {
		return false
	}
	for _, e := range edges {
		if e.label != "" {
			return false
		}
	}
	return true
}

// branches lists the machines a node fans out to.
func (l line) branches(node string) []string {
	var names []string
	for _, e := range l.out(node) {
		names = append(names, e.to)
	}
	return names
}

// meet is the machine where a node's branches meet: each branch's one
// edge, unlabelled, leads there.
func (l line) meet(node string) (string, error) {
	meet := ""
	for _, branch := range l.branches(node) {
		edges := l.out(branch)
		if len(edges) != 1 || edges[0].label != "" || (meet != "" && edges[0].to != meet) {
			return "", fmt.Errorf("the branches from %s do not meet", node)
		}
		meet = edges[0].to
	}
	return meet, nil
}

// route picks the edge to take from a node, given its machine's result.
func (l line) route(node string, r result) (edge, error) {
	for _, e := range l.out(node) {
		if e.label == "" {
			return e, nil
		}
		field, negated := strings.CutPrefix(e.label, "not ")
		value, ok := r[field].(bool)
		if !ok {
			return edge{}, fmt.Errorf("the result of %s has no field %q", node, field)
		}
		if value != negated {
			return e, nil
		}
	}
	return edge{}, fmt.Errorf("no edge from %s matches its result", node)
}

// fields lists what a machine's result must say: the field each edge
// leaving it names, and "findings" when an edge routes on a failure.
func (l line) fields(node string) (fields []string, findings bool) {
	seen := map[string]bool{}
	for _, e := range l.out(node) {
		if e.label == "" {
			continue
		}
		field, negated := strings.CutPrefix(e.label, "not ")
		if !seen[field] {
			seen[field] = true
			fields = append(fields, field)
		}
		findings = findings || negated
	}
	return fields, findings
}

// ---- the machines ----

// loadMachine reads a machine's folder: machine.json names its agent and
// model; without one, the machine runs pi through its bridge.
func loadMachine(name, dir string) machine {
	m := machine{name: name, dir: dir, harness: "pi-rpc-acp"}
	var config struct {
		Harness string `json:"harness"`
		Model   string `json:"model"`
	}
	if text, err := os.ReadFile(filepath.Join(dir, "machine.json")); err == nil {
		json.Unmarshal(text, &config)
	}
	if config.Harness != "" {
		m.harness = config.Harness
	}
	m.model = config.Model
	return m
}

// kind is the agent's family, which decides how it is pointed at the
// machine's folder: claude, codex, or pi and anything run like it.
func (m machine) kind() string {
	switch filepath.Base(m.harness) {
	case "claude", "claude-agent-acp":
		return "claude"
	case "codex", "codex-acp":
		return "codex"
	}
	return "pi"
}

// program is the ACP agent to run: pi's bridge for a machine that names
// pi, the adapters for Claude Code and Codex, else the harness as named.
func (m machine) program() string {
	switch m.harness {
	case "pi":
		return "pi-rpc-acp"
	case "claude":
		return "claude-agent-acp"
	case "codex":
		return "codex-acp"
	}
	return m.harness
}

// provider is who bills the machine's model: the part before the slash.
func (m machine) provider() string {
	provider, _, found := strings.Cut(m.model, "/")
	if !found {
		switch m.kind() {
		case "claude":
			return "anthropic"
		case "codex":
			return "openai"
		}
		return "unknown"
	}
	return provider
}

// login is the file an agent keeps its login in.
func (m machine) login() string {
	if m.kind() == "claude" {
		return filepath.Join(m.dir, ".credentials.json")
	}
	return filepath.Join(m.dir, "auth.json")
}

// keyVariable is the environment variable holding the API key for the
// machine's provider.
func (m machine) keyVariable() string {
	switch m.provider() {
	case "google":
		return "GEMINI_API_KEY"
	case "openai-codex":
		return "CODEX_API_KEY"
	case "unknown":
		return "PI_API_KEY"
	}
	return strings.ToUpper(strings.ReplaceAll(m.provider(), "-", "_")) + "_API_KEY"
}

// signedIn checks the machine has its own login, or its provider's API
// key in the environment. Claude Code on a Mac keeps its login in the
// Keychain, not in a file, so a token from `claude setup-token` counts too.
func (m machine) signedIn() error {
	if exists(m.login()) {
		return nil
	}
	if os.Getenv(m.keyVariable()) != "" {
		return nil
	}
	if m.kind() == "claude" && os.Getenv("CLAUDE_CODE_OAUTH_TOKEN") != "" {
		return nil
	}
	return fmt.Errorf("the %s cannot sign in: there is no %s in %s and no %s in the environment", m.name, filepath.Base(m.login()), m.dir, m.keyVariable())
}

// command is the ACP agent, pointed at the machine's folder and at
// nothing else, ready to speak the protocol on its stdin and stdout.
func (m machine) command(ctx context.Context, target string) *exec.Cmd {
	var args []string
	var env string
	switch m.kind() {
	case "claude":
		env = "CLAUDE_CONFIG_DIR=" + m.dir
	case "codex":
		env = "CODEX_HOME=" + m.dir
	default:
		args = []string{"--no-context-files"}
		if agents := filepath.Join(m.dir, "AGENTS.md"); exists(agents) {
			args = append(args, "--append-system-prompt", agents)
		}
		if m.model != "" {
			args = append(args, "--model", m.model)
		}
		env = "PI_CODING_AGENT_DIR=" + m.dir
	}
	cmd := exec.CommandContext(ctx, m.program(), args...)
	cmd.Dir = target
	cmd.Env = append(os.Environ(), env)
	return cmd
}

// sessionMeta is what session/new carries besides the folder: Claude
// Code's adapter is told to read only the machine's own settings.
func (m machine) sessionMeta() map[string]any {
	if m.kind() == "claude" {
		return map[string]any{"claudeCode": map[string]any{"options": map[string]any{"settingSources": []string{"user"}}}}
	}
	return nil
}

// title names a machine the way the examples do: "the doer", but
// "reviewer_2" for a machine with a number of its own.
func (m machine) title() string {
	if strings.ContainsAny(m.name, "0123456789") {
		return m.name
	}
	return "the " + m.name
}

func exists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

// ---- talking ACP to a machine ----

// talk runs a machine once as an ACP agent, in the target: it starts the
// agent, opens a session, sends the prompt, records what the machine
// generates a line at a time and what it spent, and reads its result.
func (m machine) talk(ctx context.Context, target, prompt string, r *running) (result, error) {
	rec := r.rec
	rec.machine(m.name, "started")
	defer rec.machine(m.name, "finished")

	cmd := m.command(ctx, target)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("could not run %s: %w", m.title(), err)
	}
	a := newAgent(stdin)
	go a.read(stdout)
	defer func() {
		stdin.Close()
		cmd.Wait()
	}()

	if _, err := a.call(ctx, "initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{}}, nil); err != nil {
		return nil, fmt.Errorf("could not run %s: %w", m.title(), err)
	}
	params := map[string]any{"cwd": target, "mcpServers": []any{}}
	if meta := m.sessionMeta(); meta != nil {
		params["_meta"] = meta
	}
	opened, err := a.call(ctx, "session/new", params, nil)
	if err != nil {
		return nil, fmt.Errorf("could not run %s: %w", m.title(), err)
	}
	sessionID := fmt.Sprint(opened["sessionId"])
	a.sessionID = sessionID
	r.at(m.name, a)
	defer r.at(m.name, nil)

	var text strings.Builder
	partial := ""
	onChunk := func(chunk string) {
		text.WriteString(chunk)
		partial += chunk
		for {
			i := strings.Index(partial, "\n")
			if i < 0 {
				break
			}
			rec.line(m.name, partial[:i])
			partial = partial[i+1:]
		}
	}
	answer, err := a.call(ctx, "session/prompt", map[string]any{
		"sessionId": sessionID,
		"prompt":    []map[string]any{{"type": "text", "text": prompt}},
	}, onChunk)
	if partial != "" {
		rec.line(m.name, partial)
	}
	if err != nil {
		return nil, fmt.Errorf("could not run %s: %w", m.title(), err)
	}
	if usage, ok := answer["usage"].(map[string]any); ok {
		rec.usage(m.name, m.provider(), int(num(usage["inputTokens"])), int(num(usage["outputTokens"])))
	}
	res, ok := readResult(text.String())
	if !ok {
		return nil, fmt.Errorf("%w: could not read %s's result", errNoResult, m.title())
	}
	return res, nil
}

// errNoResult marks a machine that answered with nothing the factory
// could read as a result.
var errNoResult = errors.New("no result")

// agent is the client side of one ACP conversation: JSON-RPC over the
// agent's stdin and stdout. Responses go to whoever asked, by id; the
// session's updates go to the prompt in progress.
type agent struct {
	in        io.Writer
	mu        sync.Mutex
	pending   map[int]chan map[string]any
	updates   chan map[string]any
	next      int
	sessionID string
	closed    chan struct{}
}

func newAgent(in io.Writer) *agent {
	return &agent{in: in, pending: map[int]chan map[string]any{}, updates: make(chan map[string]any, 4096), closed: make(chan struct{})}
}

// read turns the agent's stdout into messages, until it closes.
func (a *agent) read(out io.Reader) {
	defer close(a.closed)
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 1<<20), 1<<26)
	for scanner.Scan() {
		var msg map[string]any
		if json.Unmarshal(scanner.Bytes(), &msg) != nil || msg == nil {
			continue
		}
		switch {
		case msg["method"] == "session/update":
			select {
			case a.updates <- msg:
			default:
			}
		case msg["method"] != nil:
			// A request from the agent: nothing here answers those.
			if reqID, ok := msg["id"]; ok {
				a.send(map[string]any{"id": reqID, "error": map[string]any{"code": -32601, "message": "not supported"}})
			}
		default:
			a.mu.Lock()
			ch := a.pending[int(num(msg["id"]))]
			a.mu.Unlock()
			if ch != nil {
				ch <- msg
			}
		}
	}
}

func (a *agent) send(msg map[string]any) error {
	msg["jsonrpc"] = "2.0"
	text, _ := json.Marshal(msg)
	a.mu.Lock()
	defer a.mu.Unlock()
	_, err := a.in.Write(append(text, '\n'))
	return err
}

// call sends a request and waits for its response, handing the
// agent_message_chunk updates that arrive meanwhile to onChunk. Cancelling
// the context cancels the session and gives up.
func (a *agent) call(ctx context.Context, method string, params map[string]any, onChunk func(string)) (map[string]any, error) {
	a.mu.Lock()
	a.next++
	id := a.next
	ch := make(chan map[string]any, 1)
	a.pending[id] = ch
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		delete(a.pending, id)
		a.mu.Unlock()
	}()
	if err := a.send(map[string]any{"id": id, "method": method, "params": params}); err != nil {
		return nil, err
	}
	handle := func(msg map[string]any) {
		if p, ok := msg["params"].(map[string]any); ok && onChunk != nil {
			if u, ok := p["update"].(map[string]any); ok && u["sessionUpdate"] == "agent_message_chunk" {
				if c, ok := u["content"].(map[string]any); ok {
					onChunk(fmt.Sprint(c["text"]))
				}
			}
		}
	}
	for {
		select {
		case <-ctx.Done():
			if a.sessionID != "" {
				a.send(map[string]any{"method": "session/cancel", "params": map[string]any{"sessionId": a.sessionID}})
			}
			return nil, ctx.Err()
		case <-a.closed:
			return nil, errors.New("the agent stopped")
		case msg := <-a.updates:
			handle(msg)
		case msg := <-ch:
			// The updates the agent sent before its response are already
			// waiting: take them before returning, so nothing it said is
			// lost.
			for drained := false; !drained; {
				select {
				case u := <-a.updates:
					handle(u)
				default:
					drained = true
				}
			}
			if e, ok := msg["error"].(map[string]any); ok {
				return nil, fmt.Errorf("%v", e["message"])
			}
			res, _ := msg["result"].(map[string]any)
			return res, nil
		}
	}
}

// steer sends a message into the machine's running turn, with ACP's
// _session/steering, and says whether the machine took it.
func (a *agent) steer(text string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	res, err := a.call(ctx, "_session/steering", map[string]any{
		"sessionId": a.sessionID,
		"prompt":    []map[string]any{{"type": "text", "text": text}},
	}, nil)
	if err != nil {
		return err
	}
	if res["outcome"] != "injected" {
		return fmt.Errorf("%v", res["outcome"])
	}
	return nil
}

// ---- running the line ----

// prepare makes sure the target exists and is in a Git repository.
func prepare(target string) error {
	if err := os.MkdirAll(target, 0o755); err != nil {
		return err
	}
	if _, err := git(target, "rev-parse", "--show-toplevel"); err != nil {
		_, err = git(target, "init", "-q")
		return err
	}
	return nil
}

// work walks the line from start to finish. Coming back to the closer
// commits the task's work and resets the count of runs; the closer's own
// run commits the plan. Findings travel along an edge taken on a failure.
func work(ctx context.Context, l line, j job, r *running) error {
	counts := map[string]int{}
	var findings []string
	var reports []report
	var task, committed string
	node := "start"
	for node != "finish" {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if node == "start" {
			node = l.out("start")[0].to
			continue
		}
		if counts[node] >= j.attempts {
			return fmt.Errorf("a task hit its limit: the %s ran %d times; the work is left in the target", node, j.attempts)
		}
		counts[node]++
		m := l.machines[node]
		hadPlan := exists(j.plan)
		say(node, fmt.Sprintf("run %d of at most %d", counts[node], j.attempts))

		staged, err := stage(j)
		if err != nil {
			return err
		}
		res, err := m.talk(ctx, j.target, prompt(l, m, j, hadPlan, committed, findings, staged, reports), r)
		if err != nil {
			// A machine nothing routes on, such as the doer, may still have
			// done its work: an unreadable result costs it only the name
			// of its task. Where the result decides the route, it stops
			// the run.
			fields, _ := l.fields(node)
			if !errors.Is(err, errNoResult) || len(fields) > 0 || l.fansOut(node) {
				return err
			}
			r.rec.line("factory", strings.TrimPrefix(err.Error(), errNoResult.Error()+": ")+"; carrying on")
			res = result{}
		}
		reports = nil
		if l.fansOut(node) {
			for _, branch := range l.branches(node) {
				if counts[branch] >= j.attempts {
					return fmt.Errorf("a task hit its limit: %s ran %d times; the work is left in the target", branch, j.attempts)
				}
				counts[branch]++
			}
			say(node, "fans out to "+strings.Join(l.branches(node), ", "))
			if staged, err = stage(j); err != nil {
				return err
			}
			reports, err = runBranches(ctx, l, j, node, hadPlan, committed, staged, r)
			if err != nil {
				return err
			}
			if t, ok := res["task"].(string); ok && t != "" && task == "" {
				task = t
			}
			node, _ = l.meet(node)
			continue
		}
		e, err := l.route(node, res)
		if err != nil {
			return err
		}
		// The first machine to name the task after the closer is the one
		// that did it; later ones only looked at it.
		if t, ok := res["task"].(string); ok && t != "" && task == "" {
			task = t
		}
		findings = nil
		if strings.HasPrefix(e.label, "not ") {
			findings = strs(res["findings"])
		}
		committed = ""
		if node == l.closer {
			message := "Update the plan"
			if !hadPlan {
				message = "Write the plan"
			}
			if err := commitRun(j, message); err != nil {
				return err
			}
			task = ""
		} else if e.to == l.closer {
			if task == "" {
				task = "Do the next task"
			}
			if err := commitWork(j, task); err != nil {
				return err
			}
			say("factory", "committed: "+task)
			committed, task = task, ""
			counts = map[string]int{}
		}
		node = e.to
	}
	return nil
}

// stage stages the target's work, apart from its lines, and lists it.
func stage(j job) (string, error) {
	if _, err := git(j.target, "add", "-A", "--", ".", ":(exclude).assembly-lines"); err != nil {
		return "", err
	}
	return git(j.target, "diff", "--cached", "--name-only", "--relative", "--", ".", ":(exclude).assembly-lines")
}

// report is what one branch of a fan out answered.
type report struct {
	from   string
	result result
}

// runBranches runs the machines a node fans out to, all at once, and
// collects their results. The first branch to fail stops the others.
func runBranches(ctx context.Context, l line, j job, node string, hadPlan bool, committed, staged string, run *running) ([]report, error) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	branches := l.branches(node)
	reports := make([]report, len(branches))
	errs := make([]error, len(branches))
	var wg sync.WaitGroup
	for i, branch := range branches {
		wg.Add(1)
		go func(i int, branch string) {
			defer wg.Done()
			m := l.machines[branch]
			r, err := m.talk(ctx, j.target, prompt(l, m, j, hadPlan, committed, nil, staged, nil), run)
			reports[i] = report{from: branch, result: r}
			errs[i] = err
			if err != nil {
				stop()
			}
		}(i, branch)
	}
	wg.Wait()
	// The branch that failed first is the one to report: the others were
	// stopped because of it.
	var failed error
	for _, err := range errs {
		if err != nil && (failed == nil || !errors.Is(err, context.Canceled) && !strings.Contains(err.Error(), "killed")) {
			failed = err
		}
	}
	if failed != nil {
		return nil, failed
	}
	return reports, nil
}

// strs reads a result's list of strings.
func strs(value any) []string {
	var out []string
	if items, ok := value.([]any); ok {
		for _, item := range items {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}

// prompt says what the situation is, not what the machine is: that is the
// machine's own AGENTS.md.
func prompt(l line, m machine, j job, hadPlan bool, committed string, findings []string, staged string, reports []report) string {
	var b strings.Builder
	fmt.Fprintf(&b, "The seed, which says what to build, is %s\nThe plan is %s\nThe run's folder, for anything you keep for the run, is %s\n\n", j.seed, j.plan, j.run)
	if !hadPlan {
		b.WriteString("There is no plan yet.\n\n")
	}
	if committed != "" {
		fmt.Fprintf(&b, "The work for the task %q has just been committed.\n\n", committed)
	}
	if len(findings) > 0 {
		fmt.Fprintf(&b, "The previous machine was not satisfied with the work so far. Its findings:\n- %s\n\n", strings.Join(findings, "\n- "))
	}
	if reports != nil {
		b.WriteString("The branches before you have answered. Their results:\n")
		for _, r := range reports {
			text, _ := json.Marshal(r.result)
			fmt.Fprintf(&b, "- %s: %s\n", r.from, text)
		}
		b.WriteString("\n")
	} else if files := strings.Fields(staged); len(files) > 0 {
		fmt.Fprintf(&b, "These files are changed and staged in the current folder, not yet committed:\n- %s\n\n", strings.Join(files, "\n- "))
	}

	fields, wantFindings := l.fields(m.name)
	example := map[string]any{"task": "set up the project"}
	var asks []string
	for _, f := range fields {
		asks = append(asks, fmt.Sprintf("the field %q, true or false", f))
		example[f] = false
	}
	if wantFindings {
		asks = append(asks, `the field "findings", a list of short strings saying what must change, empty when there is nothing to report`)
		example["findings"] = []string{"the board logic has no unit tests"}
	}
	asks = append(asks, `the field "task" naming the task you worked on, if any`)
	sample, _ := json.Marshal(example)
	fmt.Fprintf(&b, "End your answer with your result: one line of JSON, alone on the last line, with %s. For example:\n%s\n", strings.Join(asks, "; "), sample)
	return b.String()
}

// say tells the factory's log what it is about to do.
func say(who, what string) {
	fmt.Printf("[%s] %s\n", who, what)
}

// readResult finds the last line of the answer that is JSON. A machine
// that runs its words into its result on the same line is read from the
// first brace on.
func readResult(answer string) (result, bool) {
	lines := strings.Split(strings.TrimSpace(answer), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		if at := strings.Index(line, "{"); at > 0 {
			line = line[at:]
		}
		var r result
		if json.Unmarshal([]byte(line), &r) == nil && r != nil {
			return r, true
		}
	}
	return nil, false
}

// commitWork records the target's work, and nothing else in the
// repository, in one commit: not the lines, their machines or their runs.
func commitWork(j job, message string) error {
	return commit(j.target, message, ".", ":(exclude).assembly-lines")
}

// commitRun records the run's folder, and nothing else, in a commit of
// its own.
func commitRun(j job, message string) error {
	return commit(j.target, message, j.run)
}

// commit records what the pathspecs select, in one commit. Nothing changed
// means no commit.
func commit(target, message string, pathspecs ...string) error {
	args := append([]string{"status", "--porcelain", "--"}, pathspecs...)
	status, err := git(target, args...)
	if err != nil {
		return err
	}
	if strings.TrimSpace(status) == "" {
		return nil
	}
	if _, err := git(target, append([]string{"add", "-A", "--"}, pathspecs...)...); err != nil {
		return err
	}
	_, err = git(target, append([]string{"commit", "-q", "-m", message, "--"}, pathspecs...)...)
	return err
}

func git(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("git %s: %w\n%s", strings.Join(args, " "), err, out)
	}
	return string(out), nil
}

func die(message string) {
	fmt.Fprintln(os.Stderr, message)
	os.Exit(1)
}
