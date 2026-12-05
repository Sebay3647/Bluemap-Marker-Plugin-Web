package cc.sebay.bmwebmarkers;

import de.bluecolored.bluemap.common.web.http.HttpStatusCode;

final class EditorRequestException extends RuntimeException {
    final HttpStatusCode status;
    final String code;

    EditorRequestException(HttpStatusCode status, String code, String message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
