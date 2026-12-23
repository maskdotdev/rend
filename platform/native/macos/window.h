#ifndef REND_WINDOW_H
#define REND_WINDOW_H
int window_open(const char *title, char *err); // 1 on success
void window_close(void);
int window_size(int *width, int *height); // 1 on success. Backing pixels.
#ifndef REND_LIGHT // light_present() shows its own frames.
int window_swap(void); // 1 on success
#endif
void window_title(const char *title);
#endif
