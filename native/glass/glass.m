// Liquid Glass (macOS 26) behind a window's web contents: an NSGlassEffectView at the bottom of
// the content view, where Electron puts its own vibrancy view. The window server draws it, so it
// costs the page nothing. Electron has no API for it (electron/electron#50415 was closed).

#import <AppKit/AppKit.h>
#include <node_api.h>

static NSView *ContentView(napi_env env, napi_value handle) {
  void *data = NULL;
  size_t length = 0;
  if (napi_get_buffer_info(env, handle, &data, &length) != napi_ok || length < sizeof(void *)) {
    return nil;
  }
  NSView *view = (__bridge NSView *)(*(void **)data);
  return view.window.contentView;
}

static napi_value JSBool(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

static napi_value Supported(napi_env env, napi_callback_info info) {
  if (@available(macOS 26.0, *)) return JSBool(env, true);
  return JSBool(env, false);
}

// attach(handle: Buffer, cornerRadius?: number): whether the window now has its glass, its corners
// rounded by `cornerRadius` (a frameless window's, which has no corners of its own). Attaching
// again is a no-op.
static napi_value Attach(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1) return JSBool(env, false);
  double radius = 0;
  if (argc >= 2) napi_get_value_double(env, argv[1], &radius);
  if (@available(macOS 26.0, *)) {
    NSView *content = ContentView(env, argv[0]);
    if (!content) return JSBool(env, false);
    for (NSView *view in content.subviews) {
      if ([view isKindOfClass:NSGlassEffectView.class]) return JSBool(env, true);
    }
    NSGlassEffectView *glass = [[NSGlassEffectView alloc] initWithFrame:content.bounds];
    glass.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    glass.style = NSGlassEffectViewStyleRegular;
    if (radius > 0) glass.cornerRadius = radius;
    [content addSubview:glass positioned:NSWindowBelow relativeTo:nil];
    return JSBool(env, true);
  }
  return JSBool(env, false);
}

NAPI_MODULE_INIT(/* napi_env env, napi_value exports */) {
  napi_property_descriptor properties[] = {
      {"supported", NULL, Supported, NULL, NULL, NULL, napi_default, NULL},
      {"attach", NULL, Attach, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(*properties), properties);
  return exports;
}
