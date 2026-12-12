// Minimal WebAssembly interface to the AprilTag 3 detector (tag36h11) and its pose estimator.
// Built by build.sh; loaded by src/vision/apriltag.ts. Single-threaded (nthreads = 1).
#include <stdlib.h>
#include <string.h>
#include "apriltag.h"
#include "apriltag_pose.h"
#include "tag36h11.h"

static apriltag_detector_t *td;
static apriltag_family_t *tf;

#define WASM_EXPORT(name) __attribute__((export_name(#name)))

WASM_EXPORT(at_alloc) void *at_alloc(int n) { return malloc(n); }
WASM_EXPORT(at_free) void at_free(void *p) { free(p); }

/** Creates (or reconfigures) the detector. Returns 0 on success. */
WASM_EXPORT(at_init) int at_init(float decimate, float sigma, int refine_edges, double decode_sharpening) {
  if (!td) {
    td = apriltag_detector_create();
    tf = tag36h11_create();
    apriltag_detector_add_family_bits(td, tf, 2);
    td->nthreads = 1;
  }
  td->quad_decimate = decimate;
  td->quad_sigma = sigma;
  td->refine_edges = refine_edges;
  td->decode_sharpening = decode_sharpening;
  return 0;
}

/**
 * Detects tags in an 8-bit grayscale image. Writes up to max results of 32 doubles each to out:
 * id, hamming, decision_margin, cx, cy, 4 x (x, y) corners, then (when tagsize > 0) R (9, row
 * major), t (3) and the pose error. Returns the number of detections.
 */
WASM_EXPORT(at_detect) int at_detect(unsigned char *buf, int w, int h, int stride, double tagsize,
                                     double fx, double fy, double cx, double cy, double *out, int max) {
  image_u8_t im = { .width = w, .height = h, .stride = stride, .buf = buf };
  zarray_t *dets = apriltag_detector_detect(td, &im);
  int n = zarray_size(dets);
  int k = 0;
  for (int i = 0; i < n && k < max; i++) {
    apriltag_detection_t *det;
    zarray_get(dets, i, &det);
    double *o = out + 32 * k++;
    memset(o, 0, 32 * sizeof(double));
    o[0] = det->id;
    o[1] = det->hamming;
    o[2] = det->decision_margin;
    o[3] = det->c[0];
    o[4] = det->c[1];
    for (int j = 0; j < 4; j++) { o[5 + 2 * j] = det->p[j][0]; o[6 + 2 * j] = det->p[j][1]; }
    if (tagsize > 0) {
      apriltag_detection_info_t info = { .det = det, .tagsize = tagsize, .fx = fx, .fy = fy, .cx = cx, .cy = cy };
      apriltag_pose_t pose;
      double err = estimate_tag_pose(&info, &pose);
      for (int j = 0; j < 9; j++) o[13 + j] = pose.R->data[j];
      for (int j = 0; j < 3; j++) o[22 + j] = pose.t->data[j];
      o[25] = err;
      matd_destroy(pose.R);
      matd_destroy(pose.t);
    }
  }
  apriltag_detections_destroy(dets);
  return n < max ? n : max;
}


/** Renders the tag36h11 image of an id (total_width^2 pixels, 0 or 255) into out. Returns total_width. */
WASM_EXPORT(at_tag_image) int at_tag_image(int id, unsigned char *out) {
  if (!tf) at_init(2, 0, 1, 0.25);
  image_u8_t *im = apriltag_to_image(tf, id);
  int w = im->width;
  for (int y = 0; y < im->height; y++) memcpy(out + y * w, im->buf + y * im->stride, w);
  image_u8_destroy(im);
  return w;
}
