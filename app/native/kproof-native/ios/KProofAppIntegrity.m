#import <React/RCTBridgeModule.h>
@import DeviceCheck;

/**
 * App attestation on iOS (DCAppAttestService), as four thin calls. When to call
 * them -- one key per install, which failure keeps the key and which starts
 * over -- is decided in src/services/appAttestation.ts, where it is unit tested.
 * This file only translates between the framework and the bridge.
 *
 * API: DCAppAttestService (iOS 14+): isSupported, generateKey,
 * attestKey:clientDataHash:, generateAssertion:clientDataHash:
 * (developer.apple.com/documentation/devicecheck/dcappattestservice).
 * Bytes cross the bridge as standard base64. Nothing here is logged.
 *
 * Rejection codes, so JS can tell the cases apart:
 *   INTEGRITY_UNSUPPORTED         DCErrorFeatureUnsupported, or isSupported is NO
 *   INTEGRITY_INVALID_INPUT       DCErrorInvalidInput, or a hash that is not 32 bytes
 *   INTEGRITY_INVALID_KEY         DCErrorInvalidKey (the key is gone or unusable)
 *   INTEGRITY_SERVER_UNAVAILABLE  DCErrorServerUnavailable
 *   INTEGRITY_UNKNOWN_FAILURE     DCErrorUnknownSystemFailure
 *   INTEGRITY_ERROR               anything outside DCErrorDomain
 */
@interface KProofAppIntegrity : NSObject <RCTBridgeModule>
@end

@implementation KProofAppIntegrity

RCT_EXPORT_MODULE(KProofAppIntegrity)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

static NSString *CodeFor(NSError *error) {
  if (![error.domain isEqualToString:DCErrorDomain]) {
    return @"INTEGRITY_ERROR";
  }
  switch ((DCError)error.code) {
    case DCErrorFeatureUnsupported:
      return @"INTEGRITY_UNSUPPORTED";
    case DCErrorInvalidInput:
      return @"INTEGRITY_INVALID_INPUT";
    case DCErrorInvalidKey:
      return @"INTEGRITY_INVALID_KEY";
    case DCErrorServerUnavailable:
      return @"INTEGRITY_SERVER_UNAVAILABLE";
    case DCErrorUnknownSystemFailure:
      return @"INTEGRITY_UNKNOWN_FAILURE";
  }
  return @"INTEGRITY_ERROR";
}

static void Reject(RCTPromiseRejectBlock reject, NSError *error) {
  NSString *message = [NSString stringWithFormat:@"%@ (%@ %ld)", error.localizedDescription, error.domain, (long)error.code];
  reject(CodeFor(error), message, error);
}

static NSError *NoResult(void) {
  return [NSError errorWithDomain:DCErrorDomain code:DCErrorUnknownSystemFailure userInfo:nil];
}

/** A clientDataHash from JS: base64 of exactly 32 bytes. */
static NSData *HashFrom(NSString *base64, RCTPromiseRejectBlock reject) {
  NSData *hash = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  if (hash == nil || hash.length != 32) {
    reject(@"INTEGRITY_INVALID_INPUT", @"clientDataHash must be base64 of 32 bytes", nil);
    return nil;
  }
  return hash;
}

RCT_EXPORT_METHOD(isSupported:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (@available(iOS 14.0, *)) {
    resolve(@(DCAppAttestService.sharedService.isSupported));
  } else {
    resolve(@NO);
  }
}

RCT_EXPORT_METHOD(generateKey:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject) {
  if (@available(iOS 14.0, *)) {
    DCAppAttestService *service = DCAppAttestService.sharedService;
    if (!service.isSupported) {
      reject(@"INTEGRITY_UNSUPPORTED", @"app attestation is not available on this device", nil);
      return;
    }
    [service generateKeyWithCompletionHandler:^(NSString *_Nullable keyId, NSError *_Nullable error) {
      if (error != nil || keyId == nil) {
        Reject(reject, error ?: NoResult());
        return;
      }
      resolve(keyId);
    }];
  } else {
    reject(@"INTEGRITY_UNSUPPORTED", @"app attestation needs iOS 14", nil);
  }
}

RCT_EXPORT_METHOD(attestKey:(NSString *)keyId
                  clientDataHash:(NSString *)clientDataHashBase64
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  if (@available(iOS 14.0, *)) {
    NSData *hash = HashFrom(clientDataHashBase64, reject);
    if (hash == nil) return;
    [DCAppAttestService.sharedService attestKey:keyId
                                 clientDataHash:hash
                              completionHandler:^(NSData *_Nullable attestation, NSError *_Nullable error) {
      if (error != nil || attestation == nil) {
        Reject(reject, error ?: NoResult());
        return;
      }
      resolve([attestation base64EncodedStringWithOptions:0]);
    }];
  } else {
    reject(@"INTEGRITY_UNSUPPORTED", @"app attestation needs iOS 14", nil);
  }
}

RCT_EXPORT_METHOD(generateAssertion:(NSString *)keyId
                  clientDataHash:(NSString *)clientDataHashBase64
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject) {
  if (@available(iOS 14.0, *)) {
    NSData *hash = HashFrom(clientDataHashBase64, reject);
    if (hash == nil) return;
    [DCAppAttestService.sharedService generateAssertion:keyId
                                         clientDataHash:hash
                                      completionHandler:^(NSData *_Nullable assertion, NSError *_Nullable error) {
      if (error != nil || assertion == nil) {
        Reject(reject, error ?: NoResult());
        return;
      }
      resolve([assertion base64EncodedStringWithOptions:0]);
    }];
  } else {
    reject(@"INTEGRITY_UNSUPPORTED", @"app attestation needs iOS 14", nil);
  }
}

@end
