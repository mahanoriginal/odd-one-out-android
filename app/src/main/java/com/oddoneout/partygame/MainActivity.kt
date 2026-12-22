package com.oddoneout.partygame

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.ValueCallback
import android.content.Intent
import android.net.Uri
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = if (result.resultCode == RESULT_OK) {
            WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        } else null
        fileChooserCallback?.onReceiveValue(uris)
        fileChooserCallback = null
    }
    private var gameServer: GameServer? = null
    private var serverPort = 8080

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        webView = WebView(this)
        webView.setBackgroundColor(0xFF0B0F1A.toInt())
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = true
        settings.allowFileAccessFromFileURLs = true
        settings.allowUniversalAccessFromFileURLs = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        settings.cacheMode = WebSettings.LOAD_NO_CACHE

        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                val intent = params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    type = "*/*"
                    addCategory(Intent.CATEGORY_OPENABLE)
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    fileChooserCallback = null
                    false
                }
            }
        }
        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "if (window.handleAndroidBack) { window.handleAndroidBack(); } else { 'EXIT'; }"
                ) { result ->
                    if (result == "\"EXIT\"" || result == "null") {
                        finish()
                    }
                }
            }
        })

        webView.loadUrl("file:///android_asset/www/index.html")
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            gameServer?.stop()
            gameServer = null
        } catch (_: Exception) {
        }
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun startHostServer(): String {
            return try {
                gameServer?.stop()
                gameServer = null
                // Port 8080 may still be held (other game app hosting, or TIME_WAIT
                // after a previous room): walk up until one binds.
                var server: GameServer? = null
                var lastError: Exception? = null
                for (candidate in 8080..8099) {
                    try {
                        val attempt = GameServer(applicationContext, candidate)
                        attempt.start()
                        server = attempt
                        serverPort = candidate
                        break
                    } catch (e: Exception) {
                        lastError = e
                    }
                }
                if (server == null) throw lastError ?: Exception("Could not start local server.")
                gameServer = server
                val ips = NetworkUtils.getLocalIpAddresses()
                val primaryIp = ips.firstOrNull() ?: "192.168.43.1"
                val url = "http://$primaryIp:$serverPort"
                val qrSvg = NetworkUtils.generateQrSvg(url)
                val ipsJson = JSONArray()
                ips.forEach { ipsJson.put(it) }
                JSONObject()
                    .put("ok", true)
                    .put("port", serverPort)
                    .put("primaryIp", primaryIp)
                    .put("url", url)
                    .put("ips", ipsJson)
                    .put("roomCode", server.getRoomCode())
                    .put("qrSvg", qrSvg)
                    .toString()
            } catch (e: Exception) {
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "Could not start local server.")
                    .toString()
            }
        }

        @JavascriptInterface
        fun stopHostServer(): String {
            return try {
                gameServer?.stop()
                gameServer = null
                JSONObject().put("ok", true).toString()
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("error", e.message ?: "").toString()
            }
        }

        @JavascriptInterface
        fun getNetworkInfo(): String {
            val ips = NetworkUtils.getLocalIpAddresses()
            val primaryIp = ips.firstOrNull() ?: "192.168.43.1"
            val url = "http://$primaryIp:$serverPort"
            val qrSvg = NetworkUtils.generateQrSvg(url)
            val ipsJson = JSONArray()
            ips.forEach { ipsJson.put(it) }
            return JSONObject()
                .put("primaryIp", primaryIp)
                .put("url", url)
                .put("ips", ipsJson)
                .put("qrSvg", qrSvg)
                .put("serverRunning", gameServer != null)
                .toString()
        }

        @JavascriptInterface
        fun vibrate(ms: Long) {
            try {
                val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(ms)
                }
            } catch (_: Exception) {
            }
        }
    }
}
