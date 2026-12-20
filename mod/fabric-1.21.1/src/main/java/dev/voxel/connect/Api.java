package dev.voxel.connect;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;

/** Conexión con la API de VOXEL (Cloudflare). Todo es asíncrono para no congelar el juego. */
public final class Api {
    public static final String BASE = System.getProperty("voxel.api", "https://voxel.brandoncontrerasledezma954.workers.dev/api");
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();

    public static final class ApiException extends RuntimeException {
        public final int status;
        public ApiException(int status, String msg) { super(msg); this.status = status; }
    }

    private Api() {}

    public static CompletableFuture<JsonObject> get(String path) { return send("GET", path, null); }
    public static CompletableFuture<JsonObject> post(String path, JsonObject body) { return send("POST", path, body == null ? new JsonObject() : body); }

    private static CompletableFuture<JsonObject> send(String method, String path, JsonObject body) {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(BASE + path))
                .timeout(Duration.ofSeconds(20))
                .header("Accept", "application/json")
                .header("User-Agent", "VOXEL-Connect/1.0");
        String token = Config.get().token;
        if (token != null && !token.isEmpty()) b.header("Authorization", "Bearer " + token);
        if (body != null) b.header("Content-Type", "application/json").method(method, HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8));
        else b.method(method, HttpRequest.BodyPublishers.noBody());
        return HTTP.sendAsync(b.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).thenApply(r -> {
            JsonObject o;
            try {
                JsonElement e = JsonParser.parseString(r.body() == null || r.body().isEmpty() ? "{}" : r.body());
                o = e.isJsonObject() ? e.getAsJsonObject() : new JsonObject();
            } catch (Exception ex) { o = new JsonObject(); }
            if (r.statusCode() >= 400) {
                String msg = o.has("error") ? o.get("error").getAsString() : "Error " + r.statusCode();
                throw new ApiException(r.statusCode(), msg);
            }
            return o;
        });
    }

    /** Mensaje legible de cualquier error (incluidos los envueltos por CompletableFuture). */
    public static String message(Throwable t) {
        while (t.getCause() != null && !(t instanceof ApiException)) t = t.getCause();
        if (t instanceof ApiException) return t.getMessage();
        if (t instanceof java.net.ConnectException || t instanceof java.net.http.HttpTimeoutException) return "No hay conexión con VOXEL.";
        return "Algo falló: " + t.getClass().getSimpleName();
    }
}
