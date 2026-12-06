// InsureFlow driver display (CONSUMER)
// ESP32 + SSD1306 OLED + buzzer + LEDs, mounted on the car's dashboard.
// Subscribes to signed messages from InsureFlow over MQTT and shows them:
//   emergency.dispatched  "Crash detected, help is on the way, ETA 6 min" + siren
//   claim.status          the automatic claim's status (Under Review, Approved, ...)
//
// It only trusts a message if:
//   1. the HMAC signature matches (made with this display's key),
//   2. the timestamp is within 2 minutes of the real time,
//   3. the nonce was not seen before (no replays).

#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>
#include <time.h>
#include "mbedtls/md.h"

// ─── Settings ────────────────────────────────────────────────────────────────
const char* WIFI_SSID   = "Wokwi-GUEST";
const char* WIFI_PASS   = "";
const char* MQTT_HOST   = "broker.hivemq.com";
const int   MQTT_PORT   = 1883;
const char* CAR_ID      = "CAR-PL-409";
const char* TOPIC       = "insureflow/rita-st/car/CAR-PL-409/display";
// DEMO key: must match DISPLAY-409 in backend/src/devices/registry.ts
const char* DISPLAY_KEY = "demo-display-key-DISPLAY-409";
const long  MAX_SKEW_S  = 120;

const int PIN_BUZZER    = 25;
const int PIN_LED_RED   = 4;
const int PIN_LED_GREEN = 5;
const int PIN_BTN_OK    = 13;   // "OK" button: silences the alarm and goes back to the home screen

// ─── State ───────────────────────────────────────────────────────────────────
WiFiClient net;
PubSubClient mqtt(net);
Adafruit_SSD1306 oled(128, 64, &Wire, -1);

String recentNonces[16];
int nonceIndex = 0;
bool alarmActive = false;
unsigned long alarmStarted = 0;
int accepted = 0;
int rejected = 0;

// ─── Security ────────────────────────────────────────────────────────────────
String hmacSha256Hex(const char* key, const char* msg, size_t len) {
  uint8_t out[32];
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_hmac(info, (const uint8_t*)key, strlen(key), (const uint8_t*)msg, len, out);
  char hex[65];
  for (int i = 0; i < 32; i++) sprintf(hex + i * 2, "%02x", out[i]);
  hex[64] = '\0';
  return String(hex);
}

// Compares every character, so the time taken does not reveal where a forged signature differs.
bool sameSignature(const String& a, const String& b) {
  if (a.length() != b.length()) return false;
  uint8_t diff = 0;
  for (unsigned int i = 0; i < a.length(); i++) diff |= a[i] ^ b[i];
  return diff == 0;
}

bool nonceSeen(const String& n) {
  for (int i = 0; i < 16; i++) if (recentNonces[i] == n) return true;
  recentNonces[nonceIndex] = n;
  nonceIndex = (nonceIndex + 1) % 16;
  return false;
}

// ─── Screens ─────────────────────────────────────────────────────────────────
void screen(const char* title, const String& l1, const String& l2, const String& l3) {
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(1);
  oled.setCursor(0, 0);
  oled.println(title);
  oled.drawLine(0, 10, 127, 10, SSD1306_WHITE);
  oled.setCursor(0, 16);
  oled.println(l1);
  oled.setCursor(0, 30);
  oled.println(l2);
  oled.setCursor(0, 44);
  oled.println(l3);
  oled.display();
}

void showHome() {
  digitalWrite(PIN_LED_RED, LOW);
  digitalWrite(PIN_LED_GREEN, HIGH);
  screen("InsureFlow", String(CAR_ID), "Drive safe.", String("MQTT ") + (mqtt.connected() ? "online" : "offline"));
}

void showEmergency(const String& claimId, int etaMin) {
  alarmActive = true;
  alarmStarted = millis();
  digitalWrite(PIN_LED_GREEN, LOW);
  oled.clearDisplay();
  oled.setTextColor(SSD1306_WHITE);
  oled.setTextSize(2);
  oled.setCursor(0, 0);
  oled.println("CRASH");
  oled.setTextSize(1);
  oled.setCursor(0, 20);
  oled.println("Help is on the way");
  oled.setCursor(0, 32);
  oled.printf("ETA %d min\n", etaMin);
  oled.setCursor(0, 44);
  oled.println("Claim " + claimId);
  oled.setCursor(0, 56);
  oled.println("Press OK when safe");
  oled.display();
}

void showClaimStatus(const String& claimId, const String& status) {
  digitalWrite(PIN_LED_RED, LOW);
  digitalWrite(PIN_LED_GREEN, HIGH);
  screen("Your claim", claimId, status, "InsureFlow will call");
  tone(PIN_BUZZER, 1200, 120);
}

// ─── Incoming messages ───────────────────────────────────────────────────────
void onMessage(char* topic, byte* data, unsigned int length) {
  String raw;
  raw.reserve(length);
  for (unsigned int i = 0; i < length; i++) raw += (char)data[i];

  // "<64 hex chars>.<json>"
  if (raw.length() < 66 || raw[64] != '.') { rejected++; Serial.println("REJECTED malformed"); return; }
  String sig = raw.substring(0, 64);
  String body = raw.substring(65);

  String expected = hmacSha256Hex(DISPLAY_KEY, body.c_str(), body.length());
  if (!sameSignature(sig, expected)) {
    rejected++;
    Serial.println("REJECTED bad signature: " + raw.substring(0, 90));
    return;
  }

  JsonDocument doc;
  if (deserializeJson(doc, body)) { rejected++; Serial.println("REJECTED bad JSON"); return; }

  long ts = doc["ts"] | 0L;
  long skew = labs((long)time(nullptr) - ts);
  if (skew > MAX_SKEW_S) { rejected++; Serial.printf("REJECTED stale (%ld s)\n", skew); return; }

  String nonce = doc["n"] | "";
  if (nonceSeen(nonce)) { rejected++; Serial.println("REJECTED replayed nonce " + nonce); return; }

  accepted++;
  String event = doc["e"] | "";
  JsonObject p = doc["p"];
  Serial.println("ACCEPTED " + event + " " + body);

  if (event == "emergency.dispatched") {
    showEmergency(p["claimId"] | "?", p["etaMin"] | 0);
  } else if (event == "claim.status") {
    if (!alarmActive) showClaimStatus(p["claimId"] | "?", p["status"] | "?");
  }
}

// ─── Connectivity ────────────────────────────────────────────────────────────
void connectWifiAndTime() {
  screen("InsureFlow", "Connecting WiFi...", "", "");
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(250);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  screen("InsureFlow", "Syncing time...", "", "");
  while (time(nullptr) < 1700000000) delay(250);
}

void ensureMqtt() {
  while (!mqtt.connected()) {
    String clientId = String("insureflow-display-409-") + String((uint32_t)esp_random(), HEX);
    if (mqtt.connect(clientId.c_str())) {
      mqtt.subscribe(TOPIC, 1);
      Serial.printf("MQTT connected, listening on %s\n", TOPIC);
      showHome();
    } else {
      Serial.printf("MQTT failed (state %d), retrying\n", mqtt.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_BTN_OK, INPUT_PULLUP);

  if (!oled.begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
    Serial.println("OLED not found, check SDA=21 / SCL=22");
    while (true) delay(1000);
  }
  connectWifiAndTime();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);
  mqtt.setCallback(onMessage);
  ensureMqtt();
}

void loop() {
  ensureMqtt();
  mqtt.loop();

  // Siren + flashing red LED while the alarm is active (stops by itself after 30 s)
  if (alarmActive) {
    bool phase = (millis() / 300) % 2;
    digitalWrite(PIN_LED_RED, phase);
    tone(PIN_BUZZER, phase ? 960 : 720);
    if (digitalRead(PIN_BTN_OK) == LOW || millis() - alarmStarted > 30000) {
      alarmActive = false;
      noTone(PIN_BUZZER);
      showHome();
    }
  }
  delay(20);
}
