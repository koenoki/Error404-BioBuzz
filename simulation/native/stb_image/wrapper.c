/* Photo decoding (JPEG, PNG) for the robot-from-pictures tool: stb_image, compiled to WebAssembly. */
#define STB_IMAGE_IMPLEMENTATION
#define STBI_NO_STDIO
#define STBI_ONLY_JPEG
#define STBI_ONLY_PNG
#define STBI_NO_SIMD
#include "stb_image.h"
#include <stdlib.h>

#define EXPORT(name) __attribute__((export_name(#name)))

EXPORT(img_alloc) void *img_alloc(int n) { return malloc((size_t)n); }
EXPORT(img_free) void img_free(void *p) { free(p); }

/* Decodes to 8-bit RGB. info receives width, height and the file's channel count. NULL on failure. */
EXPORT(img_decode) unsigned char *img_decode(const unsigned char *buf, int len, int *info) {
  int w = 0, h = 0, c = 0;
  unsigned char *p = stbi_load_from_memory(buf, len, &w, &h, &c, 3);
  info[0] = w;
  info[1] = h;
  info[2] = c;
  return p;
}

EXPORT(img_error) const char *img_error(void) { return stbi_failure_reason(); }
