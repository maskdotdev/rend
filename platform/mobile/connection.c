// The same line protocol as the desktop host. Only the simulator builds link
// this code. The launcher delivers a one-use connection ticket in app storage.
#include "stage.h"
#include "connection.h"
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static bool connect_error(char *err, const char *what) {
    snprintf(err, REND_ERROR, "preview %s: %s", what, strerror(errno));
    return false;
}

bool mobile_connect(bool *paused, char *err) {
#ifdef __ANDROID__
    const char *home = SDL_GetAndroidInternalStoragePath();
#else
    const char *home = getenv("HOME");
#endif
    if (!home || chdir(home)) return connect_error(err, "storage");
#ifndef __ANDROID__
    if (chdir("Documents")) return connect_error(err, "documents");
#endif
    if (chdir("rend-preview")) return connect_error(err, "directory");
    FILE *ticket = fopen("connect", "r");
    if (!ticket) return connect_error(err, "ticket");
    unlink("connect");
    unsigned port, frozen;
    char token[65];
    int fields = fscanf(ticket, "%u %u %64[0-9a-f]", &port, &frozen, token);
    fclose(ticket);
    if (fields != 3 || port == 0 || port > 65535 || frozen > 1 || strlen(token) != 64) {
        snprintf(err, REND_ERROR, "invalid preview ticket");
        return false;
    }

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return connect_error(err, "socket");
    int yes = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &yes, sizeof yes);
    struct sockaddr_in address = {
        .sin_family = AF_INET, .sin_port = htons((uint16_t)port), .sin_addr.s_addr = htonl(INADDR_LOOPBACK),
    };
    signal(SIGPIPE, SIG_IGN);
    if (connect(fd, (struct sockaddr *)&address, sizeof address) ||
        dprintf(fd, "REND %s\n", token) != 70 ||
        dup2(fd, STDIN_FILENO) < 0 || dup2(fd, STDOUT_FILENO) < 0) {
        connect_error(err, "connection");
        close(fd);
        return false;
    }
    if (fd > STDOUT_FILENO) close(fd);
    *paused = frozen != 0;
    return true;
}
