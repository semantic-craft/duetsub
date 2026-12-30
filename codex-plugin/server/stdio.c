// Codex opens one stdio connection per conversation. Keep a separate byte
// stream for each while sharing one Node runtime per build and local user.
#include <CommonCrypto/CommonDigest.h>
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
#include <sys/wait.h>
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
  if (pid) {
    int status;
    while (waitpid(pid, &status, 0) < 0) {
      if (errno != EINTR) fail("waitpid");
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status)) exit(1);
    return;
  }
  if (setsid() < 0 || (pid = fork()) < 0) _exit(1);
  if (pid) _exit(0);
  if (dup2(listener, 3) < 0) _exit(1);
  int limit = getdtablesize();
  for (int fd = 4; fd < limit; fd++) close(fd);
  int null = open("/dev/null", O_RDWR);
  for (int i = 0; i < 3; i++) if (dup2(null, i) < 0) _exit(1);
  close(null);
  execl(argv[1], argv[1], argv[2], "--shared-codex", argv[3], NULL);
  _exit(1);
}

static ssize_t read_chunk(int input, char *buf, size_t size) {
  ssize_t length;
  do length = read(input, buf, size); while (length < 0 && errno == EINTR);
  return length;
}

static int write_all(int output, const char *buf, size_t length) {
  for (size_t n = 0; n < length;) {
    ssize_t sent = write(output, buf + n, length - n);
    if (sent < 0 && errno == EINTR) continue;
    if (sent <= 0) return 0;
    n += sent;
  }
  return 1;
}

static int connect_or_spawn(const char *dir, char **argv) {
  int lock = open(dir, O_RDONLY | O_NOFOLLOW | O_DIRECTORY);
  struct stat st;
  if (lock < 0 || fstat(lock, &st) || st.st_uid != getuid() || (st.st_mode & 0077)) exit(1);
  if (flock(lock, LOCK_EX)) fail("lock");
  struct sockaddr_un addr = {.sun_family = AF_UNIX};
  snprintf(addr.sun_path, sizeof(addr.sun_path), "%s/%s.sock", dir, argv[3]);
  int fd = open_socket();
  if (connect(fd, (struct sockaddr *)&addr, sizeof(addr))) {
    if (errno != ENOENT && errno != ECONNREFUSED) goto failed;
    close(fd);
    if (lstat(addr.sun_path, &st) == 0) {
      if (!S_ISSOCK(st.st_mode) || st.st_uid != getuid()) exit(1);
      if (unlink(addr.sun_path) && errno != ENOENT) fail("stale socket");
    }
    int listener = open_socket();
    if (bind(listener, (struct sockaddr *)&addr, sizeof(addr)) || listen(listener, 128)) fail("listen");
    serve(listener, argv);
    close(listener);
    fd = open_socket();
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr))) goto failed;
  }
  close(lock);
  return fd;

failed:
  if (errno != ENOENT && errno != ECONNREFUSED && errno != ECONNRESET &&
      errno != ECONNABORTED && errno != EINTR && errno != EAGAIN) fail("connect");
  close(fd);
  close(lock);
  return -1;
}

int main(int argc, char **argv) {
  if (argc != 4 || strlen(argv[3]) != 24 ||
      strspn(argv[3], "0123456789abcdef") != 24) return 2;
  // A workspace can override the local library or runtime independently.
  // Scope the endpoint without putting paths in the socket name.
  const struct { const char *name; int path; int flag; } options[] = {
    {"HOME", 1, 0}, {"DUETSUB_SESSION_FILE", 1, 0}, {"DUETSUB_COMPANION_PORT", 0, 0},
    {"DUETSUB_ALLOWED_EXTENSION_IDS", 0, 0}, {"DUETSUB_ALLOWED_ORIGINS", 0, 0},
    {"DUETSUB_BROWSER_APP", 0, 0}, {"DUETSUB_OVERLAY_APP", 1, 0}, {"DUETSUB_PANE_HTML", 1, 0},
    {"DUETSUB_NO_FAST_PROBE", 0, 1}, {"DUETSUB_NO_LAZY_HEARTBEAT", 0, 1}
  };
  CC_SHA256_CTX ctx;
  CC_SHA256_Init(&ctx);
  CC_SHA256_Update(&ctx, argv[3], 24);
  for (size_t i = 0; i < sizeof(options) / sizeof(options[0]); ++i) {
    const char *v = getenv(options[i].name);
    if (!v) continue;
    if (options[i].flag && strcmp(v, "1") != 0) continue;
    CC_SHA256_Update(&ctx, options[i].name, (CC_LONG)strlen(options[i].name) + 1);
    CC_SHA256_Update(&ctx, v, (CC_LONG)strlen(v) + 1);
    if (v[0] != '/' && options[i].path) {
      char *cwd = getcwd(NULL, 0);
      if (!cwd) fail("getcwd");
      CC_SHA256_Update(&ctx, cwd, (CC_LONG)strlen(cwd) + 1);
      free(cwd);
    }
  }
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256_Final(digest, &ctx);
  char scoped[25];
  for (int i = 0; i < 12; ++i) snprintf(scoped + i * 2, 3, "%02x", digest[i]);
  argv[3] = scoped;
  char dir[64];
  snprintf(dir, sizeof(dir), "/tmp/duetsub-%u", (unsigned)getuid());
  umask(0077);
  if (mkdir(dir, 0700) && errno != EEXIST) fail("mkdir");
  // An idle listener may close after connect. Replay only safe unanswered
  // handshake traffic (never replay non-idempotent tools/call frames).
  char *pending = NULL;
  size_t used = 0;
  for (int attempt = 0; attempt < 2; attempt++) {
    int fd = connect_or_spawn(dir, argv);
    if (fd < 0) continue;
    signal(SIGPIPE, SIG_IGN);
    int received = 0;
    struct pollfd fds[] = {{0, POLLIN, 0}, {fd, POLLIN, 0}};
    if (used > 0 && !write_all(fd, pending, used)) {
      close(fd);
      if (attempt == 0 && !memmem(pending, used, "\"tools/call\"", 12)) continue;
      free(pending);
      return 1;
    }
    while (1) {
      if (poll(fds, 2, -1) < 0) {
        if (errno == EINTR) continue;
        fail("poll");
      }
      char buf[16384];
      if (fds[1].revents) {
        ssize_t n = read_chunk(fd, buf, sizeof(buf));
        if (n <= 0) break;
        if (!received) {
          free(pending);
          pending = NULL;
          used = 0;
        }
        received = 1;
        if (!write_all(1, buf, n)) return 0;
      }
      if (fds[0].revents) {
        ssize_t n = read_chunk(0, buf, sizeof(buf));
        if (n <= 0) return 0;
        if (!received && !attempt) {
          // Match the MCP stdio transport's maximum input buffer.
          if (used + n > 10 * 1024 * 1024) return 1;
          pending = realloc(pending, used + n);
          if (!pending) fail("realloc");
          memcpy(pending + used, buf, n);
          used += n;
        }
        if (!write_all(fd, buf, n)) break;
      }
    }
    close(fd);
    if (received) return 0;
    if (used > 0 && memmem(pending, used, "\"tools/call\"", 12)) {
      free(pending);
      return 1;
    }
  }
  free(pending);
  return 1;
}
