// Codex opens one stdio connection per conversation. Keep a separate byte
// stream for each while sharing one Node runtime per build and local user.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static void fail(const char *what) {
  perror(what);
  exit(1);
}

static int open_socket(void) {
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) fail("socket");
  return fd;
}

static void serve(int listener, char **argv) {
  // Keep the shared runtime independent of the first conversation's lifetime.
  pid_t pid = fork();
  if (pid < 0) fail("fork");
  if (pid) return;
  if (setsid() < 0 || dup2(listener, 3) < 0) _exit(1);
  int limit = getdtablesize();
  for (int fd = 4; fd < limit; fd++) close(fd);
  int null = open("/dev/null", O_RDWR);
  for (int i = 0; i < 3; i++) if (dup2(null, i) < 0) _exit(1);
  close(null);
  execl(argv[1], argv[1], argv[2], "--shared-codex", argv[3], NULL);
  _exit(1);
}

static int transfer(int input, int output) {
  char buf[16384];
  ssize_t length;
  do length = read(input, buf, sizeof(buf)); while (length < 0 && errno == EINTR);
  if (length <= 0) return 0;
  for (ssize_t n = 0; n < length;) {
    ssize_t sent = write(output, buf + n, length - n);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) return 0;
    n += sent;
  }
  return 1;
}

int main(int argc, char **argv) {
  if (argc != 4 || strlen(argv[3]) != 24 ||
      strspn(argv[3], "0123456789abcdef") != 24) return 2;
  char dir[64];
  snprintf(dir, sizeof(dir), "/tmp/duetsub-%u", (unsigned)getuid());
  umask(0077);
  if (mkdir(dir, 0700) && errno != EEXIST) fail("mkdir");
  int lock = open(dir, O_RDONLY | O_NOFOLLOW | O_DIRECTORY);
  struct stat st;
  if (lock < 0 || fstat(lock, &st) || st.st_uid != getuid() || (st.st_mode & 0077)) return 1;
  if (flock(lock, LOCK_EX)) fail("lock");
  struct sockaddr_un addr = {.sun_family = AF_UNIX};
  snprintf(addr.sun_path, sizeof(addr.sun_path), "%s/%s.sock", dir, argv[3]);
  int fd = open_socket();
  if (connect(fd, (struct sockaddr *)&addr, sizeof(addr))) {
    if (errno != ENOENT && errno != ECONNREFUSED) fail("connect");
    close(fd);
    if (lstat(addr.sun_path, &st) == 0) {
      if (!S_ISSOCK(st.st_mode) || st.st_uid != getuid()) return 1;
      if (unlink(addr.sun_path)) fail("stale socket");
    }
    int listener = open_socket();
    if (bind(listener, (struct sockaddr *)&addr, sizeof(addr)) || listen(listener, 128)) fail("listen");
    serve(listener, argv);
    close(listener);
    fd = open_socket();
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr))) fail("connect");
  }
  close(lock);
  signal(SIGPIPE, SIG_IGN);
  struct pollfd fds[] = {{0, POLLIN, 0}, {fd, POLLIN, 0}};
  while (1) {
    if (poll(fds, 2, -1) < 0) {
      if (errno == EINTR) continue;
      fail("poll");
    }
    if (fds[1].revents && !transfer(fd, 1)) break;
    if (fds[0].revents && !transfer(0, fd)) break;
  }
  return 0;
}
