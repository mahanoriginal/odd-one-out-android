package com.oddoneout.partygame

import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import java.net.Inet4Address
import java.net.NetworkInterface

object NetworkUtils {

    data class IpCandidate(val interfaceName: String, val ip: String, val priority: Int)

    fun getLocalIpAddresses(): List<String> {
        val candidates = mutableListOf<IpCandidate>()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return emptyList()
            for (intf in interfaces) {
                if (!intf.isUp || intf.isLoopback) continue
                val name = intf.name.lowercase()
                val addrs = intf.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    if (addr is Inet4Address && !addr.isLoopbackAddress) {
                        val ip = addr.hostAddress ?: continue
                        val priority = when {
                            ip.startsWith("192.168.43.") -> 1
                            name.contains("ap") || name.contains("swlan") || name.contains("softap") -> 2
                            name.startsWith("wlan") -> 3
                            ip.startsWith("192.168.") -> 4
                            ip.startsWith("10.") -> 5
                            ip.startsWith("172.") -> 6
                            else -> 10
                        }
                        candidates.add(IpCandidate(name, ip, priority))
                    }
                }
            }
        } catch (_: Exception) {
        }
        return candidates.sortedBy { it.priority }.map { it.ip }.distinct()
    }

    fun generateQrSvg(text: String): String {
        return try {
            val hints = mapOf(EncodeHintType.MARGIN to 2)
            val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints)
            val w = matrix.width
            val h = matrix.height
            val sb = StringBuilder()
            sb.append("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 $w $h' shape-rendering='crispEdges'>")
            sb.append("<rect width='$w' height='$h' fill='#FFFFFF'/>")
            sb.append("<path fill='#0B0F1A' d='")
            for (y in 0 until h) {
                for (x in 0 until w) {
                    if (matrix[x, y]) {
                        sb.append("M$x,${y}h1v1h-1z")
                    }
                }
            }
            sb.append("'/></svg>")
            sb.toString()
        } catch (e: Exception) {
            ""
        }
    }
}
