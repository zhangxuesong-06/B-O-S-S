/*
 * B-O-S-S POSIX PTY 辅助进程（前后端架构 Task 10）。
 *
 * 与 Windows 的 boss-conpty.exe 使用同一套按行 JSON 的 stdio 协议：
 *   boss-pty --cols <N> --rows <N> -- <program> [args...]
 *   stdin:  {"type":"input","data":"<base64>"} / {"type":"resize","columns":N,"rows":N} / {"type":"stop"}
 *   stdout: {"type":"output","data":"<base64 原始输出字节>"} / {"type":"exit","code":N}
 *
 * 在 Linux/macOS 上用 forkpty 分配伪终端；子进程成为新会话/进程组的组长，
 * 停止与 stdin 关闭时向整个进程组发 SIGTERM（宽限后 SIGKILL）。
 * 只承载进程与字节转发，不解析终端画面——屏幕缓冲由 src/terminal/screen.ts 维护。
 *
 * 构建：cc -O2 -Wall -Wextra -o build/boss-pty pty.c -lutil
 * 注意：本文件尚未在 Linux/macOS 原生目标上编译/实跑（本机只有 Windows/MSVC）。
 */

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

#ifdef __APPLE__
#include <util.h>
#else
#include <pty.h>
#endif

static int WriteAll(int fd, const char* data, size_t len) {
  while (len > 0) {
    ssize_t n = write(fd, data, len);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    data += n;
    len -= (size_t)n;
  }
  return 0;
}

static void WriteLine(const char* line, size_t len) {
  WriteAll(STDOUT_FILENO, line, len);
}

static const char* kBase64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static size_t Base64Encode(const unsigned char* data, size_t len, char* out) {
  size_t i = 0;
  size_t o = 0;
  while (i + 2 < len) {
    unsigned int v = ((unsigned int)data[i] << 16) | ((unsigned int)data[i + 1] << 8) | data[i + 2];
    out[o++] = kBase64[(v >> 18) & 63];
    out[o++] = kBase64[(v >> 12) & 63];
    out[o++] = kBase64[(v >> 6) & 63];
    out[o++] = kBase64[v & 63];
    i += 3;
  }
  if (i < len) {
    unsigned int v = (unsigned int)data[i] << 16;
    if (i + 1 < len) v |= (unsigned int)data[i + 1] << 8;
    out[o++] = kBase64[(v >> 18) & 63];
    out[o++] = kBase64[(v >> 12) & 63];
    out[o++] = (i + 1 < len) ? kBase64[(v >> 6) & 63] : '=';
    out[o++] = '=';
  }
  return o;
}

static int Base64Value(unsigned char c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static unsigned char* Base64Decode(const char* in, size_t len, size_t* out_len) {
  unsigned char* out = (unsigned char*)malloc(len + 1);
  if (!out) {
    *out_len = 0;
    return NULL;
  }
  size_t o = 0;
  int buffer = 0;
  int bits = 0;
  for (size_t i = 0; i < len; ++i) {
    int v = Base64Value((unsigned char)in[i]);
    if (v < 0) continue;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (unsigned char)((buffer >> bits) & 0xFF);
    }
  }
  *out_len = o;
  return out;
}

/* 极简 JSON 字段读取：协议由本程序与 Node 两端独占，值都是 base64 或 ASCII。 */
static char* StringField(const char* line, const char* key) {
  char pattern[64];
  snprintf(pattern, sizeof(pattern), "\"%s\":\"", key);
  const char* start = strstr(line, pattern);
  if (!start) return NULL;
  start += strlen(pattern);
  const char* end = strchr(start, '"');
  if (!end) return NULL;
  size_t len = (size_t)(end - start);
  char* out = (char*)malloc(len + 1);
  if (!out) return NULL;
  memcpy(out, start, len);
  out[len] = '\0';
  return out;
}

static int IntField(const char* line, const char* key, int fallback) {
  char pattern[64];
  snprintf(pattern, sizeof(pattern), "\"%s\":", key);
  const char* start = strstr(line, pattern);
  if (!start) return fallback;
  start += strlen(pattern);
  int value = 0;
  int any = 0;
  while (*start >= '0' && *start <= '9') {
    value = value * 10 + (*start - '0');
    ++start;
    any = 1;
  }
  return any ? value : fallback;
}

static long long NowMs(void) {
  struct timeval tv;
  gettimeofday(&tv, NULL);
  return (long long)tv.tv_sec * 1000LL + tv.tv_usec / 1000LL;
}

static void WriteOutput(const unsigned char* data, size_t len) {
  static const char* prefix = "{\"type\":\"output\",\"data\":\"";
  const size_t prefix_len = strlen(prefix);
  char out_buf[16384];
  const size_t chunk = 4096;
  for (size_t off = 0; off < len; off += chunk) {
    size_t part = len - off;
    if (part > chunk) part = chunk;
    memcpy(out_buf, prefix, prefix_len);
    size_t enc = Base64Encode(data + off, part, out_buf + prefix_len);
    out_buf[prefix_len + enc] = '"';
    out_buf[prefix_len + enc + 1] = '}';
    out_buf[prefix_len + enc + 2] = '\n';
    WriteLine(out_buf, prefix_len + enc + 3);
  }
}

static void HandleCommand(
    char* line,
    int master,
    pid_t child_pid,
    int* columns,
    int* rows,
    int* stopped) {
  if (strstr(line, "\"type\":\"input\"")) {
    char* b64 = StringField(line, "data");
    if (b64) {
      size_t len = 0;
      unsigned char* bytes = Base64Decode(b64, strlen(b64), &len);
      if (bytes && len > 0) {
        size_t off = 0;
        while (off < len) {
          ssize_t w = write(master, bytes + off, len - off);
          if (w > 0) {
            off += (size_t)w;
          } else if (w < 0 && errno == EINTR) {
            continue;
          } else {
            break;
          }
        }
      }
      free(bytes);
      free(b64);
    }
  } else if (strstr(line, "\"type\":\"resize\"")) {
    int cols = IntField(line, "columns", *columns);
    int rws = IntField(line, "rows", *rows);
    if (cols > 0 && rws > 0) {
      *columns = cols;
      *rows = rws;
      struct winsize next;
      memset(&next, 0, sizeof(next));
      next.ws_col = (unsigned short)cols;
      next.ws_row = (unsigned short)rws;
      ioctl(master, TIOCSWINSZ, &next);
      kill(-child_pid, SIGWINCH);
    }
  } else if (strstr(line, "\"type\":\"stop\"")) {
    *stopped = 1;
  }
}

int main(int argc, char** argv) {
  int columns = 80;
  int rows = 24;
  int command_start = -1;
  for (int i = 1; i < argc; ++i) {
    if (strcmp(argv[i], "--cols") == 0 && i + 1 < argc) {
      columns = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--rows") == 0 && i + 1 < argc) {
      rows = atoi(argv[++i]);
    } else if (strcmp(argv[i], "--") == 0) {
      command_start = i + 1;
      break;
    }
  }
  if (command_start < 0 || command_start >= argc) {
    fprintf(stderr, "usage: boss-pty --cols N --rows N -- <program> [args...]\n");
    return 2;
  }
  if (columns < 1) columns = 80;
  if (rows < 1) rows = 24;

  signal(SIGPIPE, SIG_IGN);

  struct winsize ws;
  memset(&ws, 0, sizeof(ws));
  ws.ws_col = (unsigned short)columns;
  ws.ws_row = (unsigned short)rows;

  int master = -1;
  pid_t pid = forkpty(&master, NULL, NULL, &ws);
  if (pid < 0) {
    fprintf(stderr, "forkpty failed: %s\n", strerror(errno));
    return 3;
  }
  if (pid == 0) {
    if (!getenv("TERM")) setenv("TERM", "xterm-256color", 1);
    execvp(argv[command_start], &argv[command_start]);
    fprintf(stderr, "execvp %s failed: %s\n", argv[command_start], strerror(errno));
    _exit(127);
  }
  fcntl(master, F_SETFL, fcntl(master, F_GETFL, 0) | O_NONBLOCK);

  int child_reaped = 0;
  int master_closed = 0;
  int exit_code = 0;
  int stopped = 0;
  int stop_term_sent = 0;
  long long stop_deadline = 0;
  int stdin_eof = 0;

  char stdin_buf[131072];
  size_t stdin_len = 0;
  unsigned char in_buf[8192];

  while (!(child_reaped && master_closed)) {
    if (stdin_eof && !stop_term_sent) stopped = 1;
    if (stopped && !stop_term_sent) {
      if (!stdin_eof) {
        kill(-pid, SIGTERM);
      } else {
        kill(-pid, SIGKILL);
      }
      stop_term_sent = 1;
      stop_deadline = NowMs() + 1000;
    }
    if (stop_term_sent && !child_reaped && NowMs() > stop_deadline) {
      kill(-pid, SIGKILL);
      stop_deadline = NowMs() + 60000;
    }

    struct pollfd fds[2];
    nfds_t count = 0;
    int stdin_index = -1;
    int master_index = -1;
    if (!stop_term_sent && !stdin_eof) {
      fds[count].fd = STDIN_FILENO;
      fds[count].events = POLLIN;
      stdin_index = (int)count;
      count++;
    }
    if (!master_closed) {
      fds[count].fd = master;
      fds[count].events = POLLIN;
      master_index = (int)count;
      count++;
    }
    int ready = poll(fds, count, 50);
    if (ready > 0 && stdin_index >= 0 && (fds[stdin_index].revents & (POLLIN | POLLHUP | POLLERR))) {
      ssize_t n = read(STDIN_FILENO, stdin_buf + stdin_len, sizeof(stdin_buf) - 1 - stdin_len);
      if (n <= 0) {
        stdin_eof = 1;
        stopped = 1;
      } else {
        stdin_len += (size_t)n;
        stdin_buf[stdin_len] = '\0';
        char* line = stdin_buf;
        char* nl;
        while ((nl = strchr(line, '\n')) != NULL) {
          *nl = '\0';
          HandleCommand(line, master, pid, &columns, &rows, &stopped);
          line = nl + 1;
        }
        size_t remaining = stdin_len - (size_t)(line - stdin_buf);
        if (remaining > 0) memmove(stdin_buf, line, remaining);
        stdin_len = remaining;
      }
    }
    if (ready > 0 && master_index >= 0 && (fds[master_index].revents & (POLLIN | POLLHUP | POLLERR))) {
      for (;;) {
        ssize_t n = read(master, in_buf, sizeof(in_buf));
        if (n > 0) {
          WriteOutput(in_buf, (size_t)n);
          continue;
        }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
        master_closed = 1;
        close(master);
        break;
      }
    }
    if (!child_reaped) {
      int status = 0;
      pid_t w = waitpid(pid, &status, WNOHANG);
      if (w == pid) {
        child_reaped = 1;
        if (WIFEXITED(status)) {
          exit_code = WEXITSTATUS(status);
        } else if (WIFSIGNALED(status)) {
          exit_code = 128 + WTERMSIG(status);
        } else {
          exit_code = 1;
        }
      }
    }
  }

  char exit_line[128];
  int exit_len = snprintf(exit_line, sizeof(exit_line), "{\"type\":\"exit\",\"code\":%d}\n", exit_code);
  if (exit_len > 0) WriteLine(exit_line, (size_t)exit_len);
  return 0;
}
