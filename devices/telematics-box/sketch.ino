// InsureFlow telematics box (PRODUCER)
// ESP32 + MPU6050 accelerometer + SOS button.
// Publishes signed events over MQTT:
//   accident.detected      a crash (G-force spike) or the SOS button
//   driving.harsh_braking  hard braking (used for usage-based insurance)
//   device.heartbeat       every few seconds, so InsureFlow notices if the box is unplugged
//
// Every message is "<hmac-sha256 hex>.<json>" — see devices/README.md.

#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <time.h>
#include "mbedtls/md.h"

// ─── Settings ────────────────────────────────────────────────────────────────
const char* WIFI_SSID   = "Wokwi-GUEST";
const char* WIFI_PASS   = "";
const char* MQTT_HOST   = "broker.hivemq.com";
const int   MQTT_PORT   = 1883;
const char* DEVICE_ID   = "CAR-PL-409";
const char* TOPIC       = "insureflow/rita-st/car/CAR-PL-409/events";
// DEMO key: must match backend/src/devices/registry.ts. A real device keeps it in protected flash.
const char* DEVICE_KEY  = "demo-telematics-key-CAR-PL-409";

const int PIN_SOS = 14;   // SOS button to GND (interrupt)
const int PIN_LED = 2;    // status LED: on while sending an event

// Simulated GPS position (Wokwi has no GPS module): Warsaw city centre
const float GPS_LAT = 52.2297;
const float GPS_LNG = 21.0122;

// Detection thresholds, in g (1 g = 9.81 m/s², the pull of gravity)
const float CRASH_G        = 4.0;   // total acceleration that counts as a crash
const float CRASH_RESET_G  = 2.0;   // must drop below this before another crash can fire
const float HARSH_BRAKE_G  = 0.6;   // forward deceleration (X axis) that counts as harsh braking
const float BRAKE_RESET_G  = 0.3;

const unsigned long HEARTBEAT_MS = 15000;   // backend marks the box offline after 45 s of silence

// ─── State ───────────────────────────────────────────────────────────────────
WiFiClient net;
PubSubClient mqtt(net);
Adafruit_MPU6050 mpu;

volatile bool sosPressed = false;
volatile unsigned long lastIsrMs = 0;
bool crashLatched = false;
bool brakeLatched = false;
unsigned long lastHeartbeat = 0;
unsigned long seq = 0;

void IRAM_ATTR onSos() {
  unsigned long now = millis();
  if (now - lastIsrMs > 300) {   // 300 ms debounce
    sosPressed = true;
    lastIsrMs = now;
  }
}

// ─── Security helpers ────────────────────────────────────────────────────────
String hmacSha256Hex(const char* key, const String& msg) {
  uint8_t out[32];
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  mbedtls_md_hmac(info, (const uint8_t*)key, strlen(key), (const uint8_t*)msg.c_str(), msg.length(), out);
  char hex[65];
  for (int i = 0; i < 32; i++) sprintf(hex + i * 2, "%02x", out[i]);
  hex[64] = '\0';
  return String(hex);
}

String randomNonce() {
  char n[17];
  sprintf(n, "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
  return String(n);
}

// Builds {"v":1,"id":..,"ts":..,"n":..,"e":..,"seq":..,"p":{payload}}, signs it and publishes it.
bool publishSigned(const char* eventName, const String& payloadJson) {
  seq++;
  String body = String("{\"v\":1,\"id\":\"") + DEVICE_ID + "\",\"ts\":" + String((unsigned long)time(nullptr)) +
                ",\"n\":\"" + randomNonce() + "\",\"e\":\"" + eventName + "\",\"seq\":" + String(seq) +
                ",\"p\":" + payloadJson + "}";
  String message = hmacSha256Hex(DEVICE_KEY, body) + "." + body;
  bool ok = mqtt.publish(TOPIC, message.c_str());
  Serial.printf("%s %s\n", ok ? "SENT" : "FAILED", message.c_str());
  return ok;
}

// ─── Events ──────────────────────────────────────────────────────────────────
void sendAccident(const char* trigger, float gForce) {
  digitalWrite(PIN_LED, HIGH);
  int severity = constrain((int)(gForce * 12.5), 0, 100);   // 8 g ≈ 100 %
  char p[160];
  snprintf(p, sizeof(p), "{\"trigger\":\"%s\",\"gForce\":%.2f,\"impactSeverity\":%d,\"lat\":%.4f,\"lng\":%.4f}",
           trigger, gForce, severity, GPS_LAT, GPS_LNG);
  publishSigned("accident.detected", String(p));
  delay(300);
  digitalWrite(PIN_LED, LOW);
}

void sendHarshBraking(float decelG) {
  char p[120];
  snprintf(p, sizeof(p), "{\"decelG\":%.2f,\"lat\":%.4f,\"lng\":%.4f}", decelG, GPS_LAT, GPS_LNG);
  publishSigned("driving.harsh_braking", String(p));
}

void sendHeartbeat() {
  char p[80];
  snprintf(p, sizeof(p), "{\"rssi\":%d,\"uptimeS\":%lu}", WiFi.RSSI(), millis() / 1000);
  publishSigned("device.heartbeat", String(p));
}

// ─── Connectivity ────────────────────────────────────────────────────────────
void connectWifiAndTime() {
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("WiFi");
  while (WiFi.status() != WL_CONNECTED) { delay(250); Serial.print("."); }
  Serial.println(" connected");

  // Real time is needed for the message timestamp (replay protection)
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.print("NTP time");
  while (time(nullptr) < 1700000000) { delay(250); Serial.print("."); }
  Serial.printf(" ok (%lu)\n", (unsigned long)time(nullptr));
}

void ensureMqtt() {
  while (!mqtt.connected()) {
    String clientId = String("insureflow-car-409-") + String((uint32_t)esp_random(), HEX);
    Serial.print("MQTT connecting...");
    if (mqtt.connect(clientId.c_str())) {
      Serial.println(" connected");
      sendHeartbeat();
      lastHeartbeat = millis();
    } else {
      Serial.printf(" failed (state %d), retrying\n", mqtt.state());
      delay(2000);
    }
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_SOS, INPUT_PULLUP);
  pinMode(PIN_LED, OUTPUT);
  attachInterrupt(digitalPinToInterrupt(PIN_SOS), onSos, FALLING);

  if (!mpu.begin()) {
    Serial.println("MPU6050 not found, check SDA=21 / SCL=22");
    while (true) delay(1000);
  }
  mpu.setAccelerometerRange(MPU6050_RANGE_16_G);

  connectWifiAndTime();
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setBufferSize(512);   // signed messages are longer than the 256-byte default
  ensureMqtt();
  Serial.println("Telematics box ready: change the MPU6050 acceleration or press SOS.");
}

void loop() {
  ensureMqtt();
  mqtt.loop();

  sensors_event_t a, g, temp;
  mpu.getEvent(&a, &g, &temp);
  float ax = a.acceleration.x / 9.80665;
  float ay = a.acceleration.y / 9.80665;
  float az = a.acceleration.z / 9.80665;
  float total = sqrt(ax * ax + ay * ay + az * az);

  if (sosPressed) {
    sosPressed = false;
    sendAccident("manual_sos_button", total);
  }

  // Crash: fire once per impact (latched until it calms down)
  if (total >= CRASH_G && !crashLatched) {
    crashLatched = true;
    sendAccident("high_g_impact", total);
  } else if (total < CRASH_RESET_G) {
    crashLatched = false;
  }

  // Harsh braking: strong negative X acceleration, but not a crash
  if (!crashLatched && ax <= -HARSH_BRAKE_G && !brakeLatched) {
    brakeLatched = true;
    sendHarshBraking(-ax);
  } else if (ax > -BRAKE_RESET_G) {
    brakeLatched = false;
  }

  if (millis() - lastHeartbeat >= HEARTBEAT_MS) {
    lastHeartbeat = millis();
    sendHeartbeat();
  }

  delay(50);
}
