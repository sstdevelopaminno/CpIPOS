package com.cpipos.pos
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
class LabelSheetRasterTest {
 @Test fun exactMediaDots() {
  assertEquals(LabelSheetRaster.Size(831,240,104),LabelSheetRaster.size(104.0,30.0,203))
  assertEquals(LabelSheetRaster.Size(591,354,74),LabelSheetRaster.size(50.0,30.0,300))
 }
 @Test fun paddingRemainsWhite() {
  val size=LabelSheetRaster.Size(9,2,2)
  assertArrayEquals(byteArrayOf(0x80.toByte(),0x80.toByte(),0,0),LabelSheetRaster.pack(size,9,2){x,y->y==0&&(x==0||x==8)})
 }
 @Test(expected=IllegalArgumentException::class) fun refusesScaling() {
  LabelSheetRaster.pack(LabelSheetRaster.Size(9,2,2),8,2){_,_->false}
 }
}
