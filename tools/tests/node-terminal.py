"""Drive the installed CLI on a controlling terminal using only the standard library."""
import errno
import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time


def resize(rows, columns):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


def expect(pattern, timeout=10):
    global pending
    deadline = time.monotonic() + timeout
    while True:
        clean = re.sub(rb"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*\x07)", b"", pending)
        match = re.search(pattern, clean)
        if match:
            pending = clean[match.end():]
            return match
        if not select.select([fd], [], [], max(0, deadline - time.monotonic()))[0]:
            break
        try:
            chunk = os.read(fd, 8192)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            chunk = b""
        if not chunk:
            if pattern == b"EOF":
                return
            break
        pending += chunk
    raise AssertionError((pattern, pending[-1200:]))


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def persistent_shell(command):
    shell, fd = pty.fork()
    if shell == 0:
        script = """echo ready
        read start
        /bin/sh -c 'echo cli=$$; exec "$@"' cli "$@"
        echo status=$?
        read finish"""
        os.execv('/bin/sh', ['sh', '-mc', script, 'shell', *command])
    return shell, fd


pending = b""
start = time.monotonic()
if sys.argv[1].startswith('SIG'):
    sig = getattr(signal, sys.argv[1])
    shell, fd = persistent_shell(sys.argv[2:])
    cli = runner = None
    try:
        expect(b"ready")
        original = termios.tcgetattr(fd)
        resize(24, 80)
        os.write(fd, b"\n")
        cli = int(expect(rb"cli=(\d+)\r?\n")[1])
        expect(b"julia> ", 120)
        assert not termios.tcgetattr(fd)[3] & termios.ICANON
        runner = os.tcgetpgrp(fd)
        assert runner > 1 and runner not in (cli, shell)
        deadline = time.monotonic() + 2
        os.kill(cli, sig)
        status = int(expect(rb"status=(\d+)\r?\n", 2)[1])
        assert status == 128 + sig, status
        assert termios.tcgetattr(fd) == original
        time.sleep(max(0, deadline - time.monotonic()))
        assert not alive(runner) and not alive(-runner), f"guest job {runner} survived {sig.name}"
        assert not alive(cli) and alive(shell)
        print(f"exit {status}, terminal restored and guest gone within 2 s")
    finally:
        for child in (runner, cli):
            if child and child > 1 and child != shell and alive(child):
                os.kill(child, signal.SIGKILL)
        os.write(fd, b"\n")
        os.waitpid(shell, 0)
        os.close(fd)
    sys.exit(0)

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
try:
    resize(24, 80)
    expect(b"julia> ", 120)
    print(f"prompt in {time.monotonic() - start:.2f} s")
    assert not termios.tcgetattr(fd)[3] & termios.ICANON
    os.write(fd, b"1+1\r")
    expect(rb"\n2\r?\n")
    expect(b"julia> ")
    if sys.argv[1] == "interrupt":
        resize(42, 112)
        os.write(fd, b"displaysize(stdout)\r")
        expect(rb"\(42, 112\)")
        expect(b"julia> ")
        os.write(fd, b'println(123*456); sleep(60)\r')
        expect(b"56088\r?\n")
        os.write(fd, b"\x03")
        expect(b"InterruptException", 15)
        expect(b"julia> ")
        os.write(fd, b"\x04")
    else:
        os.write(fd, b"exit()\r")
    expect(b"EOF")
    assert termios.tcgetattr(fd)[3] & termios.ICANON
except BaseException:
    os.kill(pid, signal.SIGTERM)
    raise
finally:
    _, status = os.waitpid(pid, 0)
    os.close(fd)
assert os.waitstatus_to_exitcode(status) == 0, (status, pending[-500:])
