// Finder starts an app without a terminal. Say in a dialog why Studio could not open.
#include <stdint.h>

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
void rend_studio_alert(const uint8_t *text, uint64_t length) {
    CFStringRef message = CFStringCreateWithBytes(NULL, text, (CFIndex)length, kCFStringEncodingUTF8, false);
    CFOptionFlags reply;
    CFUserNotificationDisplayAlert(0, kCFUserNotificationStopAlertLevel, NULL, NULL, NULL,
        CFSTR("Rend Studio could not open"), message, NULL, NULL, NULL, &reply);
    if (message) CFRelease(message);
}
#else
void rend_studio_alert(const uint8_t *text, uint64_t length) { (void)text; (void)length; }
#endif
