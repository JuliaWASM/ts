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
            return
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


pending = b""
start = time.monotonic()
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
