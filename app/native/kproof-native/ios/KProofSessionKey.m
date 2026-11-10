#import <React/RCTBridgeModule.h>

#if __has_include(<KProofNative/KProofNative-Swift.h>)
#import <KProofNative/KProofNative-Swift.h>
#else
#import "KProofNative-Swift.h"
#endif

/// The per-import key: generate, unwrap, discard. Work runs off the main queue.
@interface KProofSessionKey : NSObject <RCTBridgeModule>
@end

@implementation KProofSessionKey {
  KProofSessionKeyStore *_store;
  dispatch_queue_t _queue;
}

RCT_EXPORT_MODULE(KProofSessionKey)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (instancetype)init {
  if ((self = [super init])) {
    _store = [KProofSessionKeyStore new];
    _queue = dispatch_queue_create("com.masselabs.kproof.sessionkey", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

RCT_EXPORT_METHOD(generate:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_queue, ^{
    NSError *error = nil;
    NSDictionary *out = [self->_store generateAndReturnError:&error];
    if (out == nil) {
      reject(@"KEY_GENERATE", error.localizedDescription, error);
    } else {
      resolve(out);
    }
  });
}

RCT_EXPORT_METHOD(unwrap:(NSString *)handle block:(NSString *)block resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_queue, ^{
    NSError *error = nil;
    NSString *out = [self->_store unwrap:handle block:block error:&error];
    if (out == nil) {
      reject(@"KEY_UNWRAP", error.localizedDescription, error);
    } else {
      resolve(out);
    }
  });
}

RCT_EXPORT_METHOD(discard:(NSString *)handle resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  dispatch_async(_queue, ^{
    [self->_store discard:handle];
    resolve(nil);
  });
}

@end
