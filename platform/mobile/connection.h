#ifndef REND_MOBILE_CONNECTION_H
#define REND_MOBILE_CONNECTION_H
#include <stdbool.h>

// Use only the app's private development directory and a loopback connection.
bool mobile_connect(bool *paused, char *err);

#endif
